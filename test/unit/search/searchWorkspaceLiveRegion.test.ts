// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import SearchWorkspace from '@/components/app/search/SearchWorkspace';
import { useSearchNavigationStore } from '@/stores/useSearchNavigationStore';
import type { Theme, UnifiedSong } from '@/types';

// test/unit/search/searchWorkspaceLiveRegion.test.ts
// Verifies all six SearchWorkspace states expose WCAG 2.2 SC 4.1.3 live region semantics.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, params?: Record<string, unknown>) => (
                params?.n !== undefined ? `${key}:${String(params.n)}` : key
            ),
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
vi.mock('@/components/app/search/SearchResultsList', () => ({ default: () => React.createElement('div', { 'data-testid': 'search-results-list' }) }));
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

const sampleTrack: UnifiedSong = {
    id: 'song-1',
    name: 'Test Song',
    artists: [{ id: 'artist-1', name: 'Test Artist' }],
    album: { id: 'album-1', name: 'Test Album', coverUrl: '' },
    durationMs: 180000,
    sourceRef: { kind: 'local', mediaId: 'song-1' },
};

let root: Root | null = null;

beforeEach(() => {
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
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
});

const renderWorkspace = (container: HTMLElement) => {
    root = createRoot(container);
    act(() => {
        root!.render(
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

describe('SearchWorkspace live regions (WCAG 4.1.3)', () => {
    it('covers placeholder, loading, result count, submitted zero results, initial error, and pagination error states', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        renderWorkspace(container);

        // 1. Unsubmitted placeholder state: result count live region is pre-mounted and empty; placeholder is NOT a live region.
        const countLive = container.querySelector('[data-testid="search-result-count-live"]')!;
        expect(countLive).not.toBeNull();
        expect(countLive.getAttribute('role')).toBe('status');
        expect(countLive.getAttribute('aria-live')).toBe('polite');
        expect(countLive.textContent).toBe('');
        expect(container.querySelector('[data-testid="search-empty-live"]')).toBeNull();
        expect(container.textContent).toContain('search.placeholder');

        // 2. Loading state: loader exposes role="status" and aria-live="polite".
        act(() => {
            useSearchNavigationStore.setState({ isSearching: true, submittedQuery: 'ambient' });
        });
        const loader = container.querySelector('.search-loader')!;
        expect(loader.getAttribute('role')).toBe('status');
        expect(loader.getAttribute('aria-live')).toBe('polite');
        expect(countLive.textContent).toBe('');

        // 3. Result count state: pre-mounted polite live region updates with count, and load-more footer uses .search-results-footer.
        act(() => {
            useSearchNavigationStore.setState({
                isSearching: false,
                searchResults: [sampleTrack],
                resultTotal: 12,
                hasMore: true,
            });
        });
        expect(countLive.textContent).toBe('search.resultCount:12');
        const loadMoreFooter = container.querySelector('.search-results-footer');
        expect(loadMoreFooter).not.toBeNull();
        expect(loadMoreFooter?.textContent).toContain('home.loadMore');

        // 4. Pagination load-more error state: assertive alert live region inside .search-results-footer.
        act(() => {
            useSearchNavigationStore.setState({ searchError: 'Network failed' });
        });
        const loadMoreError = container.querySelector('[data-testid="search-load-more-error-live"]')!;
        expect(loadMoreError.getAttribute('role')).toBe('alert');
        expect(loadMoreError.getAttribute('aria-live')).toBe('assertive');
        expect(loadMoreError.textContent).toBe('search.error');
        expect(loadMoreError.closest('.search-results-footer')).not.toBeNull();

        // 4b. No more results and no error: footer is omitted.
        act(() => {
            useSearchNavigationStore.setState({ searchError: null, hasMore: false });
        });
        expect(container.querySelector('.search-results-footer')).toBeNull();

        // 5. Initial search error state (0 results): assertive alert live region.
        act(() => {
            useSearchNavigationStore.setState({ searchResults: [], resultTotal: 0, searchError: 'Timeout' });
        });
        const initialError = container.querySelector('[data-testid="search-error-live"]')!;
        expect(initialError.getAttribute('role')).toBe('alert');
        expect(initialError.getAttribute('aria-live')).toBe('assertive');
        expect(initialError.textContent).toBe('search.error');
        expect(countLive.textContent).toBe('');

        // 6. Submitted zero results state: polite status live region.
        act(() => {
            useSearchNavigationStore.setState({ searchError: null, submittedQuery: 'zzzz-none' });
        });
        const emptyLive = container.querySelector('[data-testid="search-empty-live"]')!;
        expect(emptyLive.getAttribute('role')).toBe('status');
        expect(emptyLive.getAttribute('aria-live')).toBe('polite');
        expect(emptyLive.textContent).toBe('home.noResults');
    });

    it('binds --search-paper to var(--bg-color, ...) and exposes WebView 110 backdrop fallback in dark and daylight modes', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(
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

        const darkWorkspace = container.querySelector<HTMLElement>('[data-testid="search-workspace"]');
        expect(darkWorkspace).not.toBeNull();
        expect(darkWorkspace?.className).not.toContain('is-daylight');
        expect(darkWorkspace?.style.getPropertyValue('--search-paper')).toBe('var(--bg-color, #08080a)');
        expect(darkWorkspace?.style.getPropertyValue('--search-backdrop-fallback')).toBe('rgba(8,8,10,0.94)');
        expect(darkWorkspace?.style.backgroundColor).toBe('');

        act(() => {
            root!.render(
                React.createElement(SearchWorkspace, {
                    theme,
                    isDaylight: true,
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

        const daylightWorkspace = container.querySelector<HTMLElement>('[data-testid="search-workspace"]');
        expect(daylightWorkspace).not.toBeNull();
        expect(daylightWorkspace?.className).toContain('is-daylight');
        expect(daylightWorkspace?.style.getPropertyValue('--search-paper')).toBe('var(--bg-color, #fafafa)');
        expect(daylightWorkspace?.style.getPropertyValue('--search-backdrop-fallback')).toBe('rgba(250,250,250,0.96)');
    });
});
