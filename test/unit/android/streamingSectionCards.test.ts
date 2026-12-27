// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamingCardItem, StreamingSectionBlock } from '../../../src/components/android/useAndroidStreamingFeeds';
import type { StreamingProviderAccordionGroup } from '../../../src/components/android/streamingSectionModels';
import { DISCOVER_SECTION, MUSIC_FEED_SECTION } from '../../../src/components/android/useBandcampMusicFeed';

// test/unit/android/streamingSectionCards.test.ts
// Deterministic jsdom behavioral tests for the four core exported components in StreamingSectionCards.tsx.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type * as ReactI18next from 'react-i18next';
import type * as BandcampMusicFeed from '../../../src/components/android/useBandcampMusicFeed';

const { retryMusicFeedMock } = vi.hoisted(() => ({
    retryMusicFeedMock: vi.fn(() => Promise.resolve()),
}));

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal<typeof ReactI18next>();
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, params?: { count?: number; loaded?: number; total?: number }) => {
                if (params?.count !== undefined) return `${key}:${params.count}`;
                if (params?.loaded !== undefined && params?.total !== undefined) {
                    return `${key}:${params.loaded}/${params.total}`;
                }
                return key;
            },
        }),
    };
});

vi.mock('../../../src/components/android/useBandcampMusicFeed', async importOriginal => {
    const actual = await importOriginal<typeof BandcampMusicFeed>();
    return {
        ...actual,
        retryMusicFeed: (...args: Parameters<typeof actual.retryMusicFeed>) => retryMusicFeedMock(...args),
    };
});

import {
    AccordionHeaderBar,
    AndroidStreamingCard,
    SectionPaginationFooter,
    StreamingProviderBadge,
} from '../../../src/components/android/StreamingSectionCards';

type FakeIntersectionRecord = {
    callback: IntersectionObserverCallback;
    options?: IntersectionObserverInit;
    observed: Element[];
    disconnected: boolean;
};

type FakeResizeRecord = {
    callback: ResizeObserverCallback;
    observed: Element[];
    disconnected: boolean;
};

const makeCardItem = (overrides: Partial<StreamingCardItem> = {}): StreamingCardItem => ({
    collection: {
        id: 'col-1',
        name: 'Glass Harbor',
        type: 'album',
        providerId: 'bandcamp',
        trackCount: 8,
        artists: [{ id: 'artist-1', name: 'Clara Vance' }],
    },
    providerId: 'bandcamp',
    providerLabel: 'Bandcamp',
    providerMark: { letter: 'B', color: '#1da0c3' },
    subtitle: 'Clara Vance',
    groupTag: 'collection',
    ...overrides,
});

const makeSection = (overrides: Partial<StreamingSectionBlock> = {}): StreamingSectionBlock => ({
    id: 'netease:albums',
    providerId: 'netease',
    providerLabel: 'NetEase',
    providerMark: { letter: 'N', color: '#e53935' },
    title: 'Albums',
    items: [makeCardItem({ providerId: 'netease', providerLabel: 'NetEase' })],
    totalCount: 20,
    hasMore: true,
    paginationKind: 'albums',
    isLoading: false,
    needsSignIn: false,
    signedIn: true,
    error: false,
    ...overrides,
});

describe('StreamingSectionCards components', () => {
    let container: HTMLDivElement;
    let root: Root;
    let intersectionInstances: FakeIntersectionRecord[];
    let resizeInstances: FakeResizeRecord[];
    let originalIntersectionObserver: typeof IntersectionObserver | undefined;
    let originalResizeObserver: typeof ResizeObserver | undefined;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        retryMusicFeedMock.mockClear();

        intersectionInstances = [];
        resizeInstances = [];
        originalIntersectionObserver = globalThis.IntersectionObserver;
        originalResizeObserver = globalThis.ResizeObserver;

        class FakeIntersectionObserver {
            private readonly record: FakeIntersectionRecord;

            constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
                this.record = { callback, options, observed: [], disconnected: false };
                intersectionInstances.push(this.record);
            }

            observe(target: Element) {
                this.record.observed.push(target);
            }

            unobserve(target: Element) {
                this.record.observed = this.record.observed.filter(el => el !== target);
            }

            disconnect() {
                this.record.disconnected = true;
            }

            takeRecords(): IntersectionObserverEntry[] {
                return [];
            }

            readonly root = null;
            readonly rootMargin = '';
            readonly thresholds = [];
        }

        class FakeResizeObserver {
            private readonly record: FakeResizeRecord;

            constructor(callback: ResizeObserverCallback) {
                this.record = { callback, observed: [], disconnected: false };
                resizeInstances.push(this.record);
            }

            observe(target: Element) {
                this.record.observed.push(target);
            }

            unobserve(target: Element) {
                this.record.observed = this.record.observed.filter(el => el !== target);
            }

            disconnect() {
                this.record.disconnected = true;
            }
        }

        vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
        vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.stubGlobal('IntersectionObserver', originalIntersectionObserver);
        vi.stubGlobal('ResizeObserver', originalResizeObserver);
        vi.restoreAllMocks();
    });

    describe('AndroidStreamingCard', () => {
        it('renders eyebrow with source badge + type badge, deduplicates subtitle matching artist, and triggers onSelect', async () => {
            const onSelect = vi.fn();
            const item = makeCardItem({ subtitle: 'Clara Vance' });

            await act(async () => {
                root.render(React.createElement(AndroidStreamingCard, {
                    item,
                    isSelected: true,
                    showSourceBadge: true,
                    onSelect,
                }));
            });

            const card = container.querySelector<HTMLButtonElement>('[data-testid="android-collection-card"]');
            expect(card).not.toBeNull();
            expect(card?.getAttribute('data-source-id')).toBe('bandcamp');
            expect(card?.getAttribute('data-collection-group')).toBe('collection');
            expect(card?.textContent).toContain('Bandcamp · android.badges.purchased');
            expect(card?.textContent).toContain('Glass Harbor');
            expect(card?.textContent).toContain('Clara Vance');
            expect(card?.textContent).toContain('android.meta.tracksCount:8');

            await act(async () => {
                card?.click();
            });
            expect(onSelect).toHaveBeenCalledTimes(1);
            expect(onSelect).toHaveBeenCalledWith(item.collection);
        });

        it('omits provider label from eyebrow when showSourceBadge is false and prefers distinct subtitle over artist line', async () => {
            const onSelect = vi.fn();
            const item = makeCardItem({ subtitle: 'Curated by Label', groupTag: 'wishlist' });

            await act(async () => {
                root.render(React.createElement(AndroidStreamingCard, {
                    item,
                    isSelected: false,
                    showSourceBadge: false,
                    onSelect,
                }));
            });

            const card = container.querySelector<HTMLButtonElement>('[data-testid="android-collection-card"]');
            expect(card?.textContent).toContain('android.badges.wishlist');
            expect(card?.textContent).not.toContain('Bandcamp ·');
            expect(card?.textContent).toContain('Curated by Label');
            expect(card?.textContent).not.toContain('Clara Vance');
        });
    });

    describe('SectionPaginationFooter', () => {
        it('auto-loads via IntersectionObserver for non-manual pagination sections', async () => {
            const onLoadMoreSection = vi.fn();
            const scrollRootRef = { current: container };
            const section = makeSection({ id: 'netease:albums', paginationKind: 'albums', hasMore: true });

            await act(async () => {
                root.render(React.createElement(SectionPaginationFooter, {
                    section,
                    scrollRootRef,
                    onLoadMoreSection,
                }));
            });

            expect(intersectionInstances).toHaveLength(1);
            expect(intersectionInstances[0].observed).toHaveLength(1);
            expect(intersectionInstances[0].options?.root).toBe(container);

            // Non-intersecting entry should not trigger load more.
            await act(async () => {
                intersectionInstances[0].callback(
                    [{ isIntersecting: false } as IntersectionObserverEntry],
                    {} as IntersectionObserver,
                );
            });
            expect(onLoadMoreSection).not.toHaveBeenCalled();

            // Intersecting entry triggers onLoadMoreSection with the section.
            await act(async () => {
                intersectionInstances[0].callback(
                    [{ isIntersecting: true } as IntersectionObserverEntry],
                    {} as IntersectionObserver,
                );
            });
            expect(onLoadMoreSection).toHaveBeenCalledTimes(1);
            expect(onLoadMoreSection).toHaveBeenCalledWith(section);
        });

        it('does not mount sentinel or IntersectionObserver for manual pagination sections, while manual button still works', async () => {
            const onLoadMoreSection = vi.fn();
            const scrollRootRef = { current: container };
            const exploreSection = makeSection({
                id: 'soundcloud:soundcloud-feed',
                providerId: 'soundcloud',
                paginationKind: 'explore',
                hasMore: true,
                moreCursor: 'cursor-2',
            });

            await act(async () => {
                root.render(React.createElement(SectionPaginationFooter, {
                    section: exploreSection,
                    scrollRootRef,
                    onLoadMoreSection,
                }));
            });

            expect(intersectionInstances).toHaveLength(0);
            expect(container.querySelector('[aria-hidden="true"].h-1')).toBeNull();

            const loadMoreBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-load-more-btn"]');
            expect(loadMoreBtn).not.toBeNull();
            expect(loadMoreBtn?.textContent).toContain('android.streaming.loadMoreProgress:1/20');

            await act(async () => {
                loadMoreBtn?.click();
            });
            expect(onLoadMoreSection).toHaveBeenCalledTimes(1);
            expect(onLoadMoreSection).toHaveBeenCalledWith(exploreSection);
        });

        it('routes moreError retry to retryMusicFeed for Bandcamp Music Feed and to onLoadMoreSection for other sections', async () => {
            const onLoadMoreSection = vi.fn();
            const scrollRootRef = { current: container };
            const musicFeedSection = makeSection({
                id: `bandcamp:${MUSIC_FEED_SECTION}`,
                providerId: 'bandcamp',
                hasMore: true,
                moreError: true,
            });

            await act(async () => {
                root.render(React.createElement(SectionPaginationFooter, {
                    section: musicFeedSection,
                    scrollRootRef,
                    onLoadMoreSection,
                }));
            });

            const alertBox = container.querySelector('[role="alert"]');
            expect(alertBox).not.toBeNull();
            const retryBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-feed-more-retry-btn"]');
            expect(retryBtn).not.toBeNull();

            await act(async () => {
                retryBtn?.click();
            });
            expect(retryMusicFeedMock).toHaveBeenCalledTimes(1);
            expect(onLoadMoreSection).not.toHaveBeenCalled();

            const otherErrorSection = makeSection({
                id: `bandcamp:${DISCOVER_SECTION}`,
                providerId: 'bandcamp',
                paginationKind: 'explore',
                hasMore: true,
                moreError: true,
            });

            await act(async () => {
                root.render(React.createElement(SectionPaginationFooter, {
                    section: otherErrorSection,
                    scrollRootRef,
                    onLoadMoreSection,
                }));
            });

            const otherRetryBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-feed-more-retry-btn"]');
            await act(async () => {
                otherRetryBtn?.click();
            });
            expect(onLoadMoreSection).toHaveBeenCalledTimes(1);
            expect(onLoadMoreSection).toHaveBeenCalledWith(otherErrorSection);
            expect(retryMusicFeedMock).toHaveBeenCalledTimes(1);
        });

        it('renders reachedEnd status notice with feed-specific i18n key when no more pages remain', async () => {
            const onLoadMoreSection = vi.fn();
            const scrollRootRef = { current: container };

            await act(async () => {
                root.render(React.createElement(SectionPaginationFooter, {
                    section: makeSection({
                        id: `bandcamp:${MUSIC_FEED_SECTION}`,
                        providerId: 'bandcamp',
                        hasMore: false,
                        reachedEnd: true,
                        error: false,
                    }),
                    scrollRootRef,
                    onLoadMoreSection,
                }));
            });
            expect(container.querySelector('[role="status"]')?.textContent).toBe('android.streaming.batch.end');

            await act(async () => {
                root.render(React.createElement(SectionPaginationFooter, {
                    section: makeSection({
                        id: `bandcamp:${DISCOVER_SECTION}`,
                        providerId: 'bandcamp',
                        hasMore: false,
                        reachedEnd: true,
                        error: false,
                    }),
                    scrollRootRef,
                    onLoadMoreSection,
                }));
            });
            expect(container.querySelector('[role="status"]')?.textContent).toBe('android.streaming.exploreEnd');
        });
    });

    describe('StreamingProviderBadge', () => {
        it('renders avatar image and falls back to letter badge on image error event', async () => {
            await act(async () => {
                root.render(React.createElement(StreamingProviderBadge, {
                    providerId: 'bandcamp',
                    providerMark: { letter: 'B', color: '#1da0c3' },
                    avatarUrl: 'https://example.com/user-avatar.png',
                }));
            });

            const avatarHost = container.querySelector('[data-testid="android-header-avatar-bandcamp"]');
            expect(avatarHost?.getAttribute('data-avatar-kind')).toBe('image');
            const img = avatarHost?.querySelector('img');
            expect(img).not.toBeNull();

            await act(async () => {
                img?.dispatchEvent(new Event('error'));
            });

            const fallbackHost = container.querySelector('[data-testid="android-header-avatar-bandcamp"]');
            expect(fallbackHost?.getAttribute('data-avatar-kind')).toBe('fallback');
            expect(fallbackHost?.textContent).toBe('B');
            expect(fallbackHost?.querySelector('img')).toBeNull();
        });
    });

    describe('AccordionHeaderBar', () => {
        it('updates parent --android-provider-height via ResizeObserver when expanded with subsections and toggles aria-expanded', async () => {
            const onToggle = vi.fn();
            const group: StreamingProviderAccordionGroup = {
                id: 'bandcamp',
                providerId: 'bandcamp',
                providerLabel: 'Bandcamp',
                providerMark: { letter: 'B', color: '#1da0c3' },
                sections: [
                    makeSection({
                        id: `bandcamp:${MUSIC_FEED_SECTION}`,
                        providerId: 'bandcamp',
                        providerLabel: 'Bandcamp',
                        title: 'Music Feed',
                    }),
                ],
                totalCount: 12,
                needsSignIn: false,
                signedIn: true,
            };

            let measuredHeight = 52;
            vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
                x: 0,
                y: 0,
                top: 0,
                left: 0,
                right: 320,
                bottom: measuredHeight,
                width: 320,
                height: measuredHeight,
                toJSON: () => ({}),
            }));

            // Collapsed state: aria-expanded is false and no ResizeObserver is attached.
            await act(async () => {
                root.render(
                    React.createElement(
                        'div',
                        { 'data-testid': 'accordion-parent' },
                        React.createElement(AccordionHeaderBar, {
                            group,
                            expanded: false,
                            onToggle,
                        }),
                    ),
                );
            });

            const parent = container.querySelector<HTMLDivElement>('[data-testid="accordion-parent"]');
            const header = container.querySelector<HTMLButtonElement>('[data-testid="android-accordion-header-bandcamp"]');
            expect(header?.getAttribute('aria-expanded')).toBe('false');
            expect(header?.getAttribute('data-expanded')).toBe('false');
            expect(resizeInstances).toHaveLength(0);
            expect(parent?.style.getPropertyValue('--android-provider-height')).toBe('');

            await act(async () => {
                header?.click();
            });
            expect(onToggle).toHaveBeenCalledWith('bandcamp');

            // Expanded state with subsection: sets initial height CSS variable and updates on ResizeObserver trigger.
            await act(async () => {
                root.render(
                    React.createElement(
                        'div',
                        { 'data-testid': 'accordion-parent' },
                        React.createElement(AccordionHeaderBar, {
                            group,
                            expanded: true,
                            onToggle,
                        }),
                    ),
                );
            });

            const expandedHeader = container.querySelector<HTMLButtonElement>('[data-testid="android-accordion-header-bandcamp"]');
            expect(expandedHeader?.getAttribute('aria-expanded')).toBe('true');
            expect(expandedHeader?.getAttribute('data-expanded')).toBe('true');
            expect(parent?.style.getPropertyValue('--android-provider-height')).toBe('52px');
            expect(resizeInstances).toHaveLength(1);
            expect(resizeInstances[0].observed).toEqual([expandedHeader]);

            measuredHeight = 68;
            await act(async () => {
                resizeInstances[0].callback([], {} as ResizeObserver);
            });
            expect(parent?.style.getPropertyValue('--android-provider-height')).toBe('68px');

            // Collapsing disconnects ResizeObserver cleanly.
            await act(async () => {
                root.render(
                    React.createElement(
                        'div',
                        { 'data-testid': 'accordion-parent' },
                        React.createElement(AccordionHeaderBar, {
                            group,
                            expanded: false,
                            onToggle,
                        }),
                    ),
                );
            });
            expect(resizeInstances[0].disconnected).toBe(true);
        });
    });
});
