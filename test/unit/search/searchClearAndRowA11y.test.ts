// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import SearchWorkspace from '@/components/app/search/SearchWorkspace';
import SearchResultRow from '@/components/app/search/SearchResultRow';
import { useSearchNavigationStore } from '@/stores/useSearchNavigationStore';
import type { Theme, UnifiedSong } from '@/types';

// test/unit/search/searchClearAndRowA11y.test.ts
// Verifies the controlled custom search clear button (visibility, clearing, focus return)
// and SearchResultRow inline artist truncation + trailing add-to-queue aria-label contract.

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

vi.mock('framer-motion', () => {
    const motionSection = React.forwardRef<HTMLElement, React.HTMLAttributes<HTMLElement> & { initial?: unknown; animate?: unknown; exit?: unknown }>(
        ({ children, initial: _i, animate: _a, exit: _e, ...rest }, ref) => (
            React.createElement('section', { ...rest, ref }, children)
        ),
    );
    return {
        AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        motion: { section: motionSection },
    };
});

vi.mock('@/components/app/search/SearchComposition', () => ({ default: () => null }));
vi.mock('@/components/app/search/SearchResultsList', () => ({ default: () => null }));
vi.mock('@/components/app/search/SearchTabs', () => ({
    default: () => null,
    useSearchSourceLabel: () => (source: string) => source,
}));
vi.mock('@/components/app/search/searchSources', () => ({
    useSearchSources: () => ({ sources: ['local'], activeProviderId: 'local' }),
}));

const theme: Theme = {
    name: 'test',
    backgroundColor: '#08080a',
    primaryColor: '#ffffff',
    accentColor: '#ff5500',
    secondaryColor: '#999999',
    fontStyle: 'sans',
    animationIntensity: 'calm',
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useSearchNavigationStore.setState({
        isSearchOpen: true,
        searchQuery: '',
        submittedQuery: '',
        searchSourceTab: 'local',
        searchKind: 'song',
        searchResults: [],
        collectionResults: [],
        resultTotal: null,
        isSearching: false,
        isLoadingMore: false,
        searchError: null,
        hasMore: false,
        scrollTop: 0,
    });
});

afterEach(() => {
    act(() => {
        root?.unmount();
    });
    root = null;
    container = null;
    document.body.replaceChildren();
});

const renderWorkspace = () => {
    if (!root) throw new Error('Test root not initialized');
    act(() => {
        root?.render(
            React.createElement(SearchWorkspace, {
                theme,
                isDaylight: false,
                onClose: () => undefined,
                onSubmitSearch: () => undefined,
                onLoadMore: () => undefined,
                onPlayTrack: () => undefined,
                onAddTrackToQueue: () => undefined,
                onOpenArtist: () => undefined,
                onOpenAlbum: () => undefined,
                onOpenCollection: () => undefined,
                hasLocalSongs: true,
            }),
        );
    });
};

describe('SearchWorkspace custom clear button', () => {
    it('omits clear button when empty, renders between input and submit when non-empty, and clears + refocuses input on click', () => {
        renderWorkspace();
        expect(container?.querySelector('[data-testid="search-clear-btn"]')).toBeNull();

        act(() => {
            useSearchNavigationStore.setState({ searchQuery: '周杰伦 Jay Chou' });
        });

        const form = container?.querySelector('form.search-field');
        const input = container?.querySelector<HTMLInputElement>('[data-testid="search-input"]');
        const clearBtn = container?.querySelector<HTMLButtonElement>('[data-testid="search-clear-btn"]');
        const submitBtn = container?.querySelector<HTMLButtonElement>('[data-testid="search-submit-btn"]');

        expect(form).not.toBeNull();
        expect(input).not.toBeNull();
        expect(clearBtn).not.toBeNull();
        expect(submitBtn).not.toBeNull();

        if (!form || !input || !clearBtn || !submitBtn) {
            throw new Error('Expected search form controls to be rendered');
        }

        const children = Array.from(form.children);
        expect(children.indexOf(input)).toBeLessThan(children.indexOf(clearBtn));
        expect(children.indexOf(clearBtn)).toBeLessThan(children.indexOf(submitBtn));
        expect(clearBtn.type).toBe('button');
        expect(clearBtn.getAttribute('aria-label')).toBe('search.clear');
        expect(clearBtn.getAttribute('title')).toBe('search.clear');
        expect(clearBtn.classList.contains('search-clear-btn')).toBe(true);

        clearBtn.focus();
        expect(document.activeElement).toBe(clearBtn);

        act(() => {
            clearBtn.click();
        });

        expect(useSearchNavigationStore.getState().searchQuery).toBe('');
        expect(container?.querySelector('[data-testid="search-clear-btn"]')).toBeNull();
        expect(document.activeElement).toBe(input);
    });
});

describe('SearchResultRow artist truncation and queue button a11y', () => {
    it('renders 24px minimum target size title, artist, and album buttons inside truncated containers, preserves click/disabled state, and sets queue aria-label', () => {
        if (!root) throw new Error('Test root not initialized');
        const onPlayTrack = vi.fn();
        const onOpenArtist = vi.fn();
        const onOpenAlbum = vi.fn();
        const onAddTrackToQueue = vi.fn();
        const track: UnifiedSong = {
            id: 'local-1',
            isLocal: true,
            name: '七里香',
            artists: [
                { id: 'artist-1', entityId: 'entity-jay', name: '周杰伦 Jay Chou' },
                { id: 'artist-2', name: '未入库合作歌手' },
            ],
            album: { id: 'album-1', entityId: 'entity-album', name: '七里香' },
            durationMs: 299000,
            sourceRef: { kind: 'local', mediaId: 'local-1' },
        };

        act(() => {
            root?.render(
                React.createElement(SearchResultRow, {
                    track,
                    index: 0,
                    style: {},
                    onPlayTrack,
                    onAddTrackToQueue,
                    onOpenArtist,
                    onOpenAlbum,
                }),
            );
        });

        const titleButton = Array.from(container?.querySelectorAll('button') ?? []).find(
            button => button.textContent === '七里香' && button.classList.contains('font-bold'),
        );
        expect(titleButton).toBeDefined();
        expect(titleButton?.classList.contains('min-h-6')).toBe(true);
        expect(titleButton?.classList.contains('min-w-6')).toBe(true);
        expect(titleButton?.classList.contains('leading-6')).toBe(true);
        expect(titleButton?.classList.contains('truncate')).toBe(true);

        const artistContainer = container?.querySelector('span.min-w-0.truncate');
        expect(artistContainer).not.toBeNull();
        expect(artistContainer?.parentElement?.classList.contains('mt-0.5')).toBe(true);
        const artistButtons = artistContainer ? Array.from(artistContainer.querySelectorAll('button')) : [];
        expect(artistButtons).toHaveLength(2);
        expect(artistButtons[0]?.classList.contains('inline-block')).toBe(true);
        expect(artistButtons[0]?.classList.contains('min-h-6')).toBe(true);
        expect(artistButtons[0]?.classList.contains('min-w-6')).toBe(true);
        expect(artistButtons[0]?.classList.contains('leading-6')).toBe(true);
        expect(artistButtons[0]?.classList.contains('align-middle')).toBe(true);
        expect(artistButtons[0]?.disabled).toBe(false);
        expect(artistButtons[1]?.classList.contains('inline-block')).toBe(true);
        expect(artistButtons[1]?.classList.contains('min-h-6')).toBe(true);
        expect(artistButtons[1]?.classList.contains('min-w-6')).toBe(true);
        expect(artistButtons[1]?.classList.contains('leading-6')).toBe(true);
        expect(artistButtons[1]?.classList.contains('align-middle')).toBe(true);
        expect(artistButtons[1]?.disabled).toBe(true);

        const albumButton = Array.from(artistContainer?.parentElement?.querySelectorAll('button') ?? []).find(
            button => button.classList.contains('max-w-[45%]'),
        );
        expect(albumButton).toBeDefined();
        expect(albumButton?.classList.contains('min-h-6')).toBe(true);
        expect(albumButton?.classList.contains('min-w-6')).toBe(true);
        expect(albumButton?.classList.contains('leading-6')).toBe(true);
        expect(albumButton?.classList.contains('truncate')).toBe(true);
        expect(albumButton?.disabled).toBe(false);

        act(() => {
            titleButton?.click();
            artistButtons[0]?.click();
            albumButton?.click();
        });
        expect(onPlayTrack).toHaveBeenCalledWith(track);
        expect(onOpenArtist).toHaveBeenCalledWith(track, '周杰伦 Jay Chou', 'artist-1', 'entity-jay');
        expect(onOpenAlbum).toHaveBeenCalledWith(track, '七里香', 'album-1', 'entity-album');

        const durationEl = container?.querySelector('span.search-row-duration');
        expect(durationEl).not.toBeNull();
        expect(durationEl?.textContent).toBe('4:59');
        expect(durationEl?.classList.contains('opacity-40')).toBe(false);

        const queueBtn = container?.querySelector<HTMLButtonElement>('[data-search-row-action="add-to-queue"]');
        expect(queueBtn).not.toBeNull();
        expect(queueBtn?.getAttribute('aria-label')).toBe('navidrome.addToQueue');
        expect(queueBtn?.getAttribute('title')).toBe('navidrome.addToQueue');

        act(() => {
            queueBtn?.click();
        });
        expect(onAddTrackToQueue).toHaveBeenCalledWith(track);
    });
});
