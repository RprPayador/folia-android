// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderCollection } from '../../../src/types/onlineMusic';
import { AndroidStreamingSectionList } from '../../../src/components/android/AndroidStreamingSectionList';
import type { StreamingCardItem, StreamingSectionBlock } from '../../../src/components/android/useAndroidStreamingFeeds';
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
                    ...props,
                }),
            );
        });
        return { onLoadMoreExplore, onRefreshProvider };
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

    it('never auto-loads Music Feed via IntersectionObserver, while Discover still auto-paginates', () => {
        const loadMoreSpy = vi.spyOn(bandcampMusicFeed, 'loadMoreMusicFeed').mockResolvedValue(undefined);
        const musicFeed = makeMusicFeedSection();
        const discover = makeDiscoverSection();
        const { onLoadMoreExplore } = renderList([musicFeed, discover]);

        // Only Discover should register an IntersectionObserver; Music Feed must not.
        expect(observers).toHaveLength(1);
        const feedSection = container.querySelector(
            `[data-testid="android-accordion-subsection-${musicFeed.id}"]`,
        );
        expect(feedSection).not.toBeNull();
        const observedElements = observers.flatMap(obs => Array.from(obs.elements));
        expect(observedElements.every(el => !feedSection!.contains(el))).toBe(true);

        // Simulating IntersectionObserver entering viewport must NOT call loadMoreMusicFeed,
        // but must still trigger Discover auto-pagination.
        act(() => {
            triggerAllIntersections();
        });
        expect(loadMoreSpy).not.toHaveBeenCalled();
        expect(onLoadMoreExplore).toHaveBeenCalledTimes(1);
        expect(onLoadMoreExplore).toHaveBeenCalledWith('bandcamp', discover.id, 'disc:next');

        // Explicitly clicking Music Feed's bottom button triggers loadMoreMusicFeed.
        const loadMoreBtn = feedSection!.querySelector<HTMLButtonElement>('[data-testid="android-load-more-btn"]');
        expect(loadMoreBtn).not.toBeNull();
        expect(loadMoreBtn!.disabled).toBe(false);
        act(() => {
            loadMoreBtn!.click();
        });
        expect(loadMoreSpy).toHaveBeenCalledTimes(1);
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
});
