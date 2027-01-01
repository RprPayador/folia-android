// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import SearchResultsList from '@/components/app/search/SearchResultsList';
import SearchResultRow from '@/components/app/search/SearchResultRow';
import SearchCollectionRow from '@/components/app/search/SearchCollectionRow';
import type { SearchCollectionResult } from '@/stores/useSearchNavigationStore';
import type { UnifiedSong } from '@/types';

// test/unit/search/searchResultsListA11y.test.ts
// 验证搜索结果虚拟列表（SearchResultsList）及行组件（SearchResultRow、SearchCollectionRow）
// 正确透传 react-window RowComponentProps.ariaAttributes，输出 role="listitem"、aria-posinset 与 aria-setsize。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'zh-CN' },
        }),
    };
});

class MockResizeObserver {
    private readonly callback: ResizeObserverCallback;

    constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
    }

    observe(target: Element) {
        this.callback(
            [
                {
                    target,
                    contentRect: {
                        width: 640,
                        height: 480,
                        top: 0,
                        left: 0,
                        bottom: 480,
                        right: 640,
                        x: 0,
                        y: 0,
                        toJSON: () => ({}),
                    },
                    borderBoxSize: [],
                    contentBoxSize: [],
                    devicePixelContentBoxSize: [],
                } as ResizeObserverEntry,
            ],
            this as unknown as ResizeObserver,
        );
    }

    unobserve() {
        // noop
    }

    disconnect() {
        // noop
    }
}

const makeTrack = (id: string, name: string): UnifiedSong => ({
    id,
    isLocal: true,
    name,
    artists: [{ id: `artist-${id}`, entityId: `entity-artist-${id}`, name: `Artist ${id}` }],
    album: { id: `album-${id}`, entityId: `entity-album-${id}`, name: `Album ${id}` },
    durationMs: 215000,
    sourceRef: { kind: 'local', mediaId: id },
});

const makeCollection = (id: string, type: 'album' | 'playlist', name: string): SearchCollectionResult => ({
    providerId: 'netease',
    id,
    type,
    name,
    artists: [{ id: `artist-${id}`, name: `Artist ${id}` }],
    trackCount: 12,
});

describe('SearchResultsList, SearchResultRow, and SearchCollectionRow ARIA listitem semantics', () => {
    let container: HTMLDivElement;
    let root: Root;
    let originalResizeObserver: typeof globalThis.ResizeObserver | undefined;

    beforeEach(() => {
        originalResizeObserver = globalThis.ResizeObserver;
        globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
        container = document.createElement('div');
        container.style.height = '480px';
        container.style.width = '640px';
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        if (originalResizeObserver) {
            globalThis.ResizeObserver = originalResizeObserver;
        } else {
            Reflect.deleteProperty(globalThis, 'ResizeObserver');
        }
    });

    it('spreads ariaAttributes onto SearchResultRow outer element', () => {
        const track = makeTrack('1', 'Track One');
        act(() => {
            root.render(
                React.createElement(SearchResultRow, {
                    track,
                    index: 2,
                    style: { height: 76 },
                    ariaAttributes: {
                        role: 'listitem',
                        'aria-posinset': 3,
                        'aria-setsize': 20,
                    },
                    onPlayTrack: vi.fn(),
                    onAddTrackToQueue: vi.fn(),
                    onOpenArtist: vi.fn(),
                    onOpenAlbum: vi.fn(),
                }),
            );
        });

        const rowRoot = container.firstElementChild;
        expect(rowRoot?.getAttribute('role')).toBe('listitem');
        expect(rowRoot?.getAttribute('aria-posinset')).toBe('3');
        expect(rowRoot?.getAttribute('aria-setsize')).toBe('20');
    });

    it('spreads ariaAttributes onto SearchCollectionRow outer element', () => {
        const collection = makeCollection('alb-1', 'album', 'Album One');
        act(() => {
            root.render(
                React.createElement(SearchCollectionRow, {
                    collection,
                    index: 1,
                    style: { height: 84 },
                    ariaAttributes: {
                        role: 'listitem',
                        'aria-posinset': 2,
                        'aria-setsize': 8,
                    },
                    onOpenCollection: vi.fn(),
                }),
            );
        });

        const rowRoot = container.firstElementChild;
        expect(rowRoot?.getAttribute('role')).toBe('listitem');
        expect(rowRoot?.getAttribute('aria-posinset')).toBe('2');
        expect(rowRoot?.getAttribute('aria-setsize')).toBe('8');
    });

    it('renders song search results with role="list" and listitem aria-posinset/aria-setsize', () => {
        const tracks = [
            makeTrack('1', 'First Song'),
            makeTrack('2', 'Second Song'),
            makeTrack('3', 'Third Song'),
        ];

        act(() => {
            root.render(
                React.createElement(SearchResultsList, {
                    tracks,
                    revealKey: 'song:test',
                    scrollTop: 0,
                    onScrollTopChange: vi.fn(),
                    onPlayTrack: vi.fn(),
                    onAddTrackToQueue: vi.fn(),
                    onOpenArtist: vi.fn(),
                    onOpenAlbum: vi.fn(),
                    onOpenCollection: vi.fn(),
                }),
            );
        });

        const listEl = container.querySelector('.search-list-scroll');
        expect(listEl?.getAttribute('role')).toBe('list');

        const items = Array.from(container.querySelectorAll('.search-list-scroll [role="listitem"]'));
        expect(items).toHaveLength(tracks.length);
        items.forEach((item, idx) => {
            expect(item.getAttribute('aria-posinset')).toBe(String(idx + 1));
            expect(item.getAttribute('aria-setsize')).toBe(String(tracks.length));
        });
    });

    it('renders collection search results with role="list" and listitem aria-posinset/aria-setsize', () => {
        const collections = [
            makeCollection('alb-1', 'album', 'Album One'),
            makeCollection('pl-2', 'playlist', 'Playlist Two'),
        ];

        act(() => {
            root.render(
                React.createElement(SearchResultsList, {
                    collections,
                    revealKey: 'album:test',
                    scrollTop: 0,
                    onScrollTopChange: vi.fn(),
                    onPlayTrack: vi.fn(),
                    onAddTrackToQueue: vi.fn(),
                    onOpenArtist: vi.fn(),
                    onOpenAlbum: vi.fn(),
                    onOpenCollection: vi.fn(),
                }),
            );
        });

        const listEl = container.querySelector('.search-list-scroll');
        expect(listEl?.getAttribute('role')).toBe('list');

        const items = Array.from(container.querySelectorAll('.search-list-scroll [role="listitem"]'));
        expect(items).toHaveLength(collections.length);
        items.forEach((item, idx) => {
            expect(item.getAttribute('aria-posinset')).toBe(String(idx + 1));
            expect(item.getAttribute('aria-setsize')).toBe(String(collections.length));
        });
    });
});
