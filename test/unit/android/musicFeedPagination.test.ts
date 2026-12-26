// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderCollection } from '../../../src/types/onlineMusic';
import {
    AndroidStreamingSectionList,
    isBandcampMusicFeedSection,
    isManualPaginationSection,
    isProviderFeedSection,
} from '../../../src/components/android/AndroidStreamingSectionList';
import type { StreamingCardItem, StreamingSectionBlock, StreamingSongItem } from '../../../src/components/android/useAndroidStreamingFeeds';
import * as bandcampMusicFeed from '../../../src/components/android/useBandcampMusicFeed';

// Component unit tests verifying strict manual pagination, top refresh semantics,
// and bottom reachedEnd placement for Bandcamp Music Feed in AndroidStreamingSectionList.

interface ObservedEntry {
    callback: IntersectionObserverCallback;
    elements: Set<Element>;
}

const makeCardItem = (index: number, providerId: 'bandcamp' = 'bandcamp'): StreamingCardItem => {
    const collection: ProviderCollection = {
        id: `bc:a:${index}`,
        providerId,
        type: 'album',
        name: `Release ${index + 1}`,
        trackCount: 8,
        artists: [{ id: `artist-${index}`, name: `Artist ${index + 1}` }],
    };
    return {
        collection,
        providerId,
        providerLabel: 'Bandcamp',
        providerMark: { color: '#1da0c3', letter: 'B' },
        subtitle: `Artist ${index + 1}`,
        groupTag: 'album',
    };
};

const makeMusicFeedSection = (overrides: Partial<StreamingSectionBlock> = {}): StreamingSectionBlock => ({
    id: `rec:bandcamp:${bandcampMusicFeed.MUSIC_FEED_SECTION}`,
    providerId: 'bandcamp',
    providerLabel: 'Bandcamp',
    providerMark: { color: '#1da0c3', letter: 'B' },
    title: 'Music Feed',
    items: Array.from({ length: 4 }, (_, i) => makeCardItem(i)),
    hasMore: true,
    paginationKind: 'explore',
    isLoading: false,
    isRefreshing: false,
    isLoadingMore: false,
    needsSignIn: false,
    signedIn: true,
    error: false,
    batchAction: 'latest',
    reachedEnd: false,
    refreshNotice: null,
    moreError: false,
    ...overrides,
});

const makeDiscoverSection = (overrides: Partial<StreamingSectionBlock> = {}): StreamingSectionBlock => ({
    id: `rec:bandcamp:${bandcampMusicFeed.DISCOVER_SECTION}`,
    providerId: 'bandcamp',
    providerLabel: 'Bandcamp',
    providerMark: { color: '#1da0c3', letter: 'B' },
    title: 'Discover',
    items: Array.from({ length: 4 }, (_, i) => makeCardItem(100 + i)),
    hasMore: true,
    moreCursor: 'disc:next',
    paginationKind: 'explore',
    isLoading: false,
    isRefreshing: false,
    isLoadingMore: false,
    needsSignIn: false,
    signedIn: true,
    error: false,
    ...overrides,
});

const makeSoundCloudFeedSection = (overrides: Partial<StreamingSectionBlock> = {}): StreamingSectionBlock => {
    const songs: StreamingSongItem[] = Array.from({ length: 3 }, (_, i) => ({
        song: {
            id: `sc:t:${i + 1}`,
            source: 'online',
            providerId: 'soundcloud',
            sourceRef: { kind: 'online', providerId: 'soundcloud', mediaId: `sc:t:${i + 1}` },
            name: `SoundCloud Track ${i + 1}`,
            artists: [{ id: `sc-artist-${i + 1}`, name: `SC Artist ${i + 1}` }],
            album: { id: `sc-album-${i + 1}`, name: `SC Album ${i + 1}` },
            durationMs: 185_000,
        },
        subtitle: `SC Artist ${i + 1} posted`,
    }));
    return {
        id: 'rec:soundcloud:soundcloud-feed',
        providerId: 'soundcloud',
        providerLabel: 'SoundCloud',
        providerMark: { color: '#ff5500', letter: 'S' },
        title: 'Feed',
        items: [],
        songs,
        hasMore: true,
        moreCursor: 'sc:feed:page-2',
        paginationKind: 'explore',
        isLoading: false,
        isRefreshing: false,
        isLoadingMore: false,
        needsSignIn: false,
        signedIn: true,
        error: false,
        ...overrides,
    };
};

const makeAlbumsSection = (overrides: Partial<StreamingSectionBlock> = {}): StreamingSectionBlock => ({
    id: 'albums:bandcamp',
    providerId: 'bandcamp',
    providerLabel: 'Bandcamp',
    providerMark: { color: '#1da0c3', letter: 'B' },
    title: 'Saved Albums',
    items: Array.from({ length: 4 }, (_, i) => makeCardItem(200 + i)),
    hasMore: true,
    paginationKind: 'albums',
    isLoading: false,
    isRefreshing: false,
    isLoadingMore: false,
    needsSignIn: false,
    signedIn: true,
    error: false,
    ...overrides,
});

describe('Bandcamp Music Feed manual pagination in AndroidStreamingSectionList', () => {
    let container: HTMLDivElement;
    let root: Root;
    let observers: ObservedEntry[];

    const triggerAllIntersections = () => {
        for (const entry of observers) {
            const records: IntersectionObserverEntry[] = Array.from(entry.elements).map(target => ({
                target,
                isIntersecting: true,
                intersectionRatio: 1,
                boundingClientRect: target.getBoundingClientRect(),
                intersectionRect: target.getBoundingClientRect(),
                rootBounds: null,
                time: Date.now(),
            }));
            if (records.length > 0) {
                entry.callback(records, {} as IntersectionObserver);
            }
        }
    };

    const renderList = (
        sections: StreamingSectionBlock[],
        props: Partial<React.ComponentProps<typeof AndroidStreamingSectionList>> = {},
    ) => {
        const onLoadMoreExplore = vi.fn();
        const onLoadMoreAlbums = vi.fn();
        const onRefreshProvider = vi.fn();
        act(() => {
            root.render(
                React.createElement(AndroidStreamingSectionList, {
                    sections,
                    columns: 2,
                    layoutMode: 'accordion',
                    expandedCarouselSectionId: null,
                    onExpandedCarouselSectionChange: vi.fn(),
                    hasMiniPlayer: false,
                    useLeftRail: false,
                    showSourceBadges: false,
                    selectedCollection: null,
                    onSelectCollection: vi.fn(),
                    onTriggerWebLogin: vi.fn(),
                    onTriggerQrLogin: vi.fn(),
                    onTriggerCookieLogin: vi.fn(),
                    onRefresh: vi.fn(),
                    onRefreshProvider,
                    onLoadMoreExplore,
                    onLoadMoreAlbums,
                    ...props,
                }),
            );
        });
        return { onLoadMoreExplore, onLoadMoreAlbums, onRefreshProvider };
    };

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        observers = [];
        container = document.createElement('div');
        Object.defineProperty(container, 'clientWidth', { value: 400, configurable: true });
        Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
        document.body.appendChild(container);
        root = createRoot(container);

        class MockResizeObserver {
            private cb: ResizeObserverCallback;
            constructor(cb: ResizeObserverCallback) {
                this.cb = cb;
            }
            observe(target: Element) {
                this.cb(
                    [
                        {
                            target,
                            contentRect: {
                                width: 400,
                                height: 600,
                                top: 0,
                                left: 0,
                                bottom: 600,
                                right: 400,
                                x: 0,
                                y: 0,
                                toJSON: () => ({}),
                            },
                        } as ResizeObserverEntry,
                    ],
                    this as unknown as ResizeObserver,
                );
            }
            unobserve() {}
            disconnect() {}
        }

        class MockIntersectionObserver {
            private entry: ObservedEntry;
            constructor(callback: IntersectionObserverCallback) {
                this.entry = { callback, elements: new Set() };
                observers.push(this.entry);
            }
            observe(target: Element) {
                this.entry.elements.add(target);
            }
            unobserve(target: Element) {
                this.entry.elements.delete(target);
            }
            disconnect() {
                this.entry.elements.clear();
            }
        }

        vi.stubGlobal('ResizeObserver', MockResizeObserver);
        vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('classifies Music Feed and all explore sections as manual pagination while preserving feed helper contracts', () => {
        expect(isManualPaginationSection({ id: 'rec:bandcamp:bandcamp-music-feed', paginationKind: 'explore' })).toBe(true);
        expect(isManualPaginationSection({ id: 'rec:bandcamp:bandcamp-music-feed' })).toBe(true);
        expect(isManualPaginationSection({ id: 'rec:bandcamp:bandcamp-discover', paginationKind: 'explore' })).toBe(true);
        expect(isManualPaginationSection({ id: 'rec:soundcloud:soundcloud-feed', paginationKind: 'explore' })).toBe(true);
        expect(isManualPaginationSection({ id: 'rec:soundcloud:sc-sel-mix', paginationKind: 'explore' })).toBe(true);
        expect(isManualPaginationSection({ id: 'albums:bandcamp', paginationKind: 'albums' })).toBe(false);

        expect(isBandcampMusicFeedSection({ id: 'rec:bandcamp:bandcamp-music-feed' })).toBe(true);
        expect(isBandcampMusicFeedSection({ id: 'rec:bandcamp:bandcamp-discover' })).toBe(false);
        expect(isProviderFeedSection({ id: 'rec:bandcamp:bandcamp-discover' })).toBe(false);
        expect(isProviderFeedSection({ id: 'rec:bandcamp:bandcamp-music-feed' })).toBe(true);
        expect(isProviderFeedSection({ id: 'rec:soundcloud:soundcloud-feed' })).toBe(true);
    });

    it('never auto-loads Music Feed, Bandcamp Discover, or SoundCloud Feed via IntersectionObserver; only explicit clicks paginate', () => {
        const loadMoreSpy = vi.spyOn(bandcampMusicFeed, 'loadMoreMusicFeed').mockResolvedValue(undefined);
        const musicFeed = makeMusicFeedSection();
        const discover = makeDiscoverSection();
        const soundCloudFeed = makeSoundCloudFeedSection();
        const { onLoadMoreExplore } = renderList([musicFeed, discover, soundCloudFeed]);

        // Neither Music Feed nor Discover nor SoundCloud Feed may mount an IntersectionObserver.
        expect(observers).toHaveLength(0);

        act(() => {
            triggerAllIntersections();
        });
        expect(loadMoreSpy).not.toHaveBeenCalled();
        expect(onLoadMoreExplore).not.toHaveBeenCalled();

        // Clicking Music Feed's Load More triggers loadMoreMusicFeed.
        const feedSection = container.querySelector(
            `[data-testid="android-accordion-subsection-${musicFeed.id}"]`,
        );
        expect(feedSection).not.toBeNull();
        const feedLoadMoreBtn = feedSection!.querySelector<HTMLButtonElement>('[data-testid="android-load-more-btn"]');
        expect(feedLoadMoreBtn).not.toBeNull();
        expect(feedLoadMoreBtn!.disabled).toBe(false);
        act(() => {
            feedLoadMoreBtn!.click();
        });
        expect(loadMoreSpy).toHaveBeenCalledTimes(1);

        // Clicking Discover's Load More triggers onLoadMoreExplore with its cursor.
        const discoverSection = container.querySelector(
            `[data-testid="android-accordion-subsection-${discover.id}"]`,
        );
        expect(discoverSection).not.toBeNull();
        const discoverLoadMoreBtn = discoverSection!.querySelector<HTMLButtonElement>('[data-testid="android-load-more-btn"]');
        expect(discoverLoadMoreBtn).not.toBeNull();
        expect(discoverLoadMoreBtn!.disabled).toBe(false);
        act(() => {
            discoverLoadMoreBtn!.click();
        });
        expect(onLoadMoreExplore).toHaveBeenCalledTimes(1);
        expect(onLoadMoreExplore).toHaveBeenCalledWith('bandcamp', discover.id, 'disc:next');

        // Expand SoundCloud accordion and verify FeedSongList footer also mounts 0 observers and loads on click.
        const scHeader = container.querySelector<HTMLButtonElement>('[data-testid="android-accordion-header-soundcloud"]');
        expect(scHeader).not.toBeNull();
        act(() => {
            scHeader!.click();
        });
        expect(observers).toHaveLength(0);
        const scLoadMoreBtn = container.querySelector<HTMLButtonElement>(
            `[data-testid="android-load-more-btn"][data-section-id="${soundCloudFeed.id}"]`,
        );
        expect(scLoadMoreBtn).not.toBeNull();
        act(() => {
            scLoadMoreBtn!.click();
        });
        expect(onLoadMoreExplore).toHaveBeenCalledTimes(2);
        expect(onLoadMoreExplore).toHaveBeenLastCalledWith('soundcloud', soundCloudFeed.id, 'sc:feed:page-2');
    });

    it('keeps auto-pagination enabled for non-explore albums sections', () => {
        const albums = makeAlbumsSection();
        const { onLoadMoreAlbums } = renderList([albums, makeAlbumsSection({ id: 'albums:soundcloud', providerId: 'soundcloud' })]);

        expect(observers).toHaveLength(1);
        act(() => {
            triggerAllIntersections();
        });
        expect(onLoadMoreAlbums).toHaveBeenCalledTimes(1);
        expect(onLoadMoreAlbums).toHaveBeenCalledWith('bandcamp');
    });

    it('renders Discover reachedEnd status and routes Discover moreError retry to onLoadMoreExplore without calling retryMusicFeed', () => {
        const retrySpy = vi.spyOn(bandcampMusicFeed, 'retryMusicFeed').mockResolvedValue(undefined);
        const discover = makeDiscoverSection({ hasMore: false, moreCursor: undefined, reachedEnd: true });
        renderList([makeMusicFeedSection(), discover]);

        const discoverSection = container.querySelector(
            `[data-testid="android-accordion-subsection-${discover.id}"]`,
        )!;
        const status = discoverSection.querySelector('[role="status"]');
        expect(status).not.toBeNull();
        expect(status!.textContent).toBe('No more items to load.');
        expect(discoverSection.querySelector('[data-testid="android-load-more-btn"]')).toBeNull();

        // When moreError is active on Discover, retry must invoke onLoadMoreExplore rather than retryMusicFeed.
        const { onLoadMoreExplore } = renderList([
            makeMusicFeedSection(),
            makeDiscoverSection({ hasMore: true, moreCursor: 'disc:retry-2', moreError: true }),
        ]);
        expect(discoverSection.querySelector('[data-testid="android-load-more-btn"]')).toBeNull();
        const retryBtn = discoverSection.querySelector<HTMLButtonElement>('[data-testid="android-feed-more-retry-btn"]');
        expect(retryBtn).not.toBeNull();
        act(() => {
            retryBtn!.click();
        });
        expect(retrySpy).not.toHaveBeenCalled();
        expect(onLoadMoreExplore).toHaveBeenCalledTimes(1);
        expect(onLoadMoreExplore).toHaveBeenCalledWith('bandcamp', discover.id, 'disc:retry-2');
    });

    it('disables the manual load-more button with spinner while loading more to block duplicate requests', () => {
        const loadMoreSpy = vi.spyOn(bandcampMusicFeed, 'loadMoreMusicFeed').mockResolvedValue(undefined);
        const musicFeed = makeMusicFeedSection({ isLoadingMore: true });
        renderList([musicFeed]);

        const loadMoreBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-load-more-btn"]');
        expect(loadMoreBtn).not.toBeNull();
        expect(loadMoreBtn!.disabled).toBe(true);
        expect(loadMoreBtn!.querySelector('.animate-spin')).not.toBeNull();

        act(() => {
            loadMoreBtn!.click();
        });
        expect(loadMoreSpy).not.toHaveBeenCalled();
    });

    it('uses android.streaming.batch.latest on the top refresh button and invokes refreshMusicFeed', () => {
        const refreshSpy = vi.spyOn(bandcampMusicFeed, 'refreshMusicFeed').mockResolvedValue(undefined);
        const musicFeed = makeMusicFeedSection({ batchAction: undefined });
        renderList([musicFeed]);

        const refreshBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-feed-refresh-btn"]');
        expect(refreshBtn).not.toBeNull();
        expect(refreshBtn!.getAttribute('aria-label')).toBe('Refresh Music Feed from the latest releases');
        expect(refreshBtn!.getAttribute('title')).toBe('Refresh Music Feed from the latest releases');

        act(() => {
            refreshBtn!.click();
        });
        expect(refreshSpy).toHaveBeenCalledTimes(1);

        // Error state switches the label to android.streaming.batch.retry.
        renderList([makeMusicFeedSection({ error: true, batchAction: 'retry' })]);
        const retryRefreshBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-feed-refresh-btn"]');
        expect(retryRefreshBtn!.getAttribute('aria-label')).toBe('Retry Music Feed');
    });

    it('renders reachedEnd status at the bottom after cards and suppresses it on moreError or section error', () => {
        const retrySpy = vi.spyOn(bandcampMusicFeed, 'retryMusicFeed').mockResolvedValue(undefined);
        const musicFeed = makeMusicFeedSection({ hasMore: false, reachedEnd: true });
        renderList([musicFeed]);

        const feedSection = container.querySelector(
            `[data-testid="android-accordion-subsection-${musicFeed.id}"]`,
        )!;
        const status = feedSection.querySelector('[role="status"]');
        const cards = feedSection.querySelectorAll('[data-testid="android-collection-card"]');
        expect(status).not.toBeNull();
        expect(status!.textContent).toBe('End of Music Feed. Refresh to see the latest releases.');
        expect(cards.length).toBeGreaterThan(0);
        // Verify DOM order: status node appears AFTER the last rendered card.
        const lastCard = cards[cards.length - 1];
        expect(Boolean(lastCard.compareDocumentPosition(status!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
        expect(feedSection.querySelector('[data-testid="android-load-more-btn"]')).toBeNull();

        // When moreError is active, show retry alert instead of load-more button or reachedEnd.
        renderList([makeMusicFeedSection({ hasMore: true, moreError: true, reachedEnd: true })]);
        expect(feedSection.querySelector('[data-testid="android-load-more-btn"]')).toBeNull();
        expect(feedSection.querySelector('[role="status"]')).toBeNull();
        const moreRetryBtn = feedSection.querySelector<HTMLButtonElement>('[data-testid="android-feed-more-retry-btn"]');
        expect(moreRetryBtn).not.toBeNull();
        act(() => {
            moreRetryBtn!.click();
        });
        expect(retrySpy).toHaveBeenCalledTimes(1);

        // When top refresh error is active, do not display reachedEnd at the bottom.
        renderList([makeMusicFeedSection({ hasMore: false, reachedEnd: true, error: true, batchAction: 'retry' })]);
        expect(feedSection.querySelector('[role="status"]')).toBeNull();
    });

    it('skips virtualized auto-pagination for Music Feed in carousel-expanded mode and places reachedEnd at the bottom', () => {
        const loadMoreSpy = vi.spyOn(bandcampMusicFeed, 'loadMoreMusicFeed').mockResolvedValue(undefined);
        const musicFeed = makeMusicFeedSection({ hasMore: true });
        const discover = makeDiscoverSection();
        renderList([musicFeed, discover], {
            layoutMode: 'carousel',
            expandedCarouselSectionId: musicFeed.id,
        });

        // Initial render of virtualized list with 4 items immediately shows the pagination-footer row;
        // Music Feed must NOT auto-load on onRowsRendered.
        expect(loadMoreSpy).not.toHaveBeenCalled();
        const loadMoreBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-load-more-btn"]');
        expect(loadMoreBtn).not.toBeNull();
        act(() => {
            loadMoreBtn!.click();
        });
        expect(loadMoreSpy).toHaveBeenCalledTimes(1);

        // When reachedEnd is true in virtualized mode, status appears after cards.
        renderList([makeMusicFeedSection({ hasMore: false, reachedEnd: true }), discover], {
            layoutMode: 'carousel',
            expandedCarouselSectionId: musicFeed.id,
        });
        const status = container.querySelector('[role="status"]');
        const cards = container.querySelectorAll('[data-testid="android-collection-card"]');
        expect(status).not.toBeNull();
        expect(status!.textContent).toBe('End of Music Feed. Refresh to see the latest releases.');
        expect(cards.length).toBeGreaterThan(0);
        const lastCard = cards[cards.length - 1];
        expect(Boolean(lastCard.compareDocumentPosition(status!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    });

    it('skips virtualized auto-pagination for Discover in single and carousel-expanded modes, and supports manual load, retry, and reachedEnd', () => {
        const retrySpy = vi.spyOn(bandcampMusicFeed, 'retryMusicFeed').mockResolvedValue(undefined);
        const discover = makeDiscoverSection({ hasMore: true, moreCursor: 'disc:v1' });

        // 1. Single virtualized mode (carousel layout with a single section enters single mode).
        const singleRender = renderList([discover], { layoutMode: 'carousel' });
        expect(singleRender.onLoadMoreExplore).not.toHaveBeenCalled();
        const singleBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-load-more-btn"]');
        expect(singleBtn).not.toBeNull();
        act(() => {
            singleBtn!.click();
        });
        expect(singleRender.onLoadMoreExplore).toHaveBeenCalledTimes(1);
        expect(singleRender.onLoadMoreExplore).toHaveBeenCalledWith('bandcamp', discover.id, 'disc:v1');

        // 2. Carousel-expanded virtualized mode: no auto-load, retry routes to onLoadMoreExplore, reachedEnd shows explore copy.
        const expandedRender = renderList([makeMusicFeedSection(), discover], {
            layoutMode: 'carousel',
            expandedCarouselSectionId: discover.id,
        });
        expect(expandedRender.onLoadMoreExplore).not.toHaveBeenCalled();
        const expandedBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-load-more-btn"]');
        expect(expandedBtn).not.toBeNull();
        act(() => {
            expandedBtn!.click();
        });
        expect(expandedRender.onLoadMoreExplore).toHaveBeenCalledTimes(1);
        expect(expandedRender.onLoadMoreExplore).toHaveBeenCalledWith('bandcamp', discover.id, 'disc:v1');

        const retryRender = renderList(
            [makeMusicFeedSection(), makeDiscoverSection({ hasMore: true, moreCursor: 'disc:v2', moreError: true })],
            {
                layoutMode: 'carousel',
                expandedCarouselSectionId: discover.id,
            },
        );
        const retryBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-feed-more-retry-btn"]');
        expect(retryBtn).not.toBeNull();
        act(() => {
            retryBtn!.click();
        });
        expect(retrySpy).not.toHaveBeenCalled();
        expect(retryRender.onLoadMoreExplore).toHaveBeenCalledTimes(1);
        expect(retryRender.onLoadMoreExplore).toHaveBeenCalledWith('bandcamp', discover.id, 'disc:v2');

        renderList(
            [makeMusicFeedSection(), makeDiscoverSection({ hasMore: false, moreCursor: undefined, reachedEnd: true })],
            {
                layoutMode: 'carousel',
                expandedCarouselSectionId: discover.id,
            },
        );
        const status = container.querySelector('[role="status"]');
        expect(status).not.toBeNull();
        expect(status!.textContent).toBe('No more items to load.');
    });
});
