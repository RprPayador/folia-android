// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '../../../src/types';
import type { ProviderCollection } from '../../../src/types/onlineMusic';
import * as coverUrlModule from '../../../src/utils/coverUrl';
import * as songMetadataModule from '../../../src/services/onlineMusic/songMetadata';
import { AndroidGalleryCard } from '../../../src/components/android/AndroidGalleryCard';
import { AndroidCollectionDetail } from '../../../src/components/android/AndroidCollectionDetail';
import { AndroidLocalLibraryView } from '../../../src/components/android/AndroidHomeSections';
import { AndroidStreamingSectionList, FeedTrackRow } from '../../../src/components/android/AndroidStreamingSectionList';
import { computeStreamingBottomPaddingPx, useSafeAreaBottomPx } from '../../../src/components/android/androidVirtualLayout';
import type { StreamingSectionBlock } from '../../../src/components/android/useAndroidStreamingFeeds';

// test/unit/android/androidListVirtualization.test.ts
// Verifies Solution 2: react-window virtualization bounds mounted DOM nodes for large
// Android local and streaming lists, and React.memo / stable callbacks prevent sibling re-renders.

const makeSong = (index: number): SongResult & { sourceRef: { providerId: 'soundcloud'; trackId: string } } => ({
    id: `song-${index}`,
    name: `Track ${index + 1}`,
    artists: [{ id: `artist-${index}`, name: `Artist ${index + 1}` }],
    album: { id: `album-${index}`, name: `Album ${index + 1}` },
    durationMs: 210_000,
    sourceRef: { providerId: 'soundcloud', trackId: `sc-${index}` },
} as unknown as SongResult & { sourceRef: { providerId: 'soundcloud'; trackId: string } });

const makeCollection = (index: number): ProviderCollection => ({
    id: `col-${index}`,
    providerId: 'bandcamp',
    type: 'album',
    name: `Album Collection ${index + 1}`,
    trackCount: 10,
    artists: [{ id: `a-${index}`, name: `Artist ${index + 1}` }],
} as ProviderCollection);

describe('Android library virtualization and memoization', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        Object.defineProperty(container, 'clientWidth', { value: 400, configurable: true });
        Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
        document.body.appendChild(container);
        root = createRoot(container);

        // Provide a deterministic ResizeObserver in jsdom so react-window List measures a 400x600 viewport.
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
                            contentRect: { width: 400, height: 600, top: 0, left: 0, bottom: 600, right: 400, x: 0, y: 0, toJSON: () => ({}) },
                        } as ResizeObserverEntry,
                    ],
                    this as unknown as ResizeObserver,
                );
            }
            unobserve() {}
            disconnect() {}
        }
        vi.stubGlobal('ResizeObserver', MockResizeObserver);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.unstubAllGlobals();
    });

    it('keeps AndroidGalleryCard memoized when parent re-renders with unchanged primitive props', () => {
        const coverSpy = vi.spyOn(coverUrlModule, 'getSizedCoverUrl');
        const onSelect = vi.fn();

        const Harness = ({ tick }: { tick: number }) => React.createElement(
            'div',
            { 'data-tick': tick },
            React.createElement(AndroidGalleryCard, {
                title: 'Memoized Album',
                subtitle: 'Artist',
                coverUrl: 'https://example.test/cover.jpg',
                isSelected: false,
                dataSourceId: 'bandcamp',
                dataCollectionGroup: 'album',
                onSelect,
            }),
        );

        act(() => {
            root.render(React.createElement(Harness, { tick: 0 }));
        });
        expect(coverSpy).toHaveBeenCalledTimes(1);

        act(() => {
            root.render(React.createElement(Harness, { tick: 1 }));
        });
        // React.memo prevents re-executing AndroidGalleryCard when all props remain referentially identical.
        expect(coverSpy).toHaveBeenCalledTimes(1);
        coverSpy.mockRestore();
    });

    it('does not re-render unaffected FeedTrackRow siblings when active track changes', () => {
        const artistSpy = vi.spyOn(songMetadataModule, 'getSongArtistLabel');
        const onPlay = vi.fn();
        const item0 = { song: makeSong(0), providerId: 'soundcloud' as const, providerLabel: 'SoundCloud' };
        const item1 = { song: makeSong(1), providerId: 'soundcloud' as const, providerLabel: 'SoundCloud' };

        const Harness = ({ activeIndex }: { activeIndex: number }) => React.createElement(
            'div',
            null,
            React.createElement(FeedTrackRow, { item: item0, index: 0, isActive: activeIndex === 0, onPlay }),
            React.createElement(FeedTrackRow, { item: item1, index: 1, isActive: activeIndex === 1, onPlay }),
        );

        act(() => {
            root.render(React.createElement(Harness, { activeIndex: -1 }));
        });
        expect(artistSpy).toHaveBeenCalledTimes(2);

        act(() => {
            root.render(React.createElement(Harness, { activeIndex: 1 }));
        });
        // Only row 1 changed isActive; row 0 bailed out via React.memo so total calls increase by 1 (not 2).
        expect(artistSpy).toHaveBeenCalledTimes(3);
        artistSpy.mockRestore();
    });

    it('virtualizes AndroidLocalLibraryView so 500 local albums mount only viewport + overscan cards', () => {
        const localSongs = Array.from({ length: 500 }, (_, i) => ({
            id: `local-${i}`,
            importedMetadata: {
                title: `Track ${i + 1}`,
                albumName: `Album ${i + 1}`,
                artistNames: [`Artist ${i + 1}`],
            },
        })) as unknown as React.ComponentProps<typeof AndroidLocalLibraryView>['localSongs'];

        act(() => {
            root.render(
                React.createElement(AndroidLocalLibraryView, {
                    localSongs,
                    columns: 2,
                    isBusy: false,
                    selectedCollection: null,
                    hasMiniPlayer: false,
                    useLeftRail: false,
                    onSelectCollection: vi.fn(),
                    onImportFolder: vi.fn(),
                    onRescanFolders: vi.fn(),
                }),
            );
        });

        const mountedCards = container.querySelectorAll('.android-gallery-card').length;
        expect(mountedCards).toBeGreaterThan(0);
        expect(mountedCards).toBeLessThan(60);
    });

    it('virtualizes AndroidStreamingSectionList in single mode for 500 cards and 500 songs', () => {
        const cardSection: StreamingSectionBlock = {
            id: 'bandcamp-albums',
            providerId: 'bandcamp',
            providerLabel: 'Bandcamp',
            providerMark: { color: '#1da0c3', letter: 'B' },
            title: 'Collection',
            items: Array.from({ length: 500 }, (_, i) => ({
                collection: makeCollection(i),
                providerId: 'bandcamp',
                providerLabel: 'Bandcamp',
                providerMark: { color: '#1da0c3', letter: 'B' },
                subtitle: `Artist ${i + 1}`,
                groupTag: 'album',
            })),
            totalCount: 500,
            isLoading: false,
            error: false,
            signedIn: true,
            needsSignIn: false,
        };

        act(() => {
            root.render(
                React.createElement(AndroidStreamingSectionList, {
                    sections: [cardSection],
                    columns: 2,
                    layoutMode: 'accordion',
                    expandedCarouselSectionId: null,
                    onExpandedCarouselSectionChange: vi.fn(),
                    hasMiniPlayer: false,
                    useLeftRail: false,
                    showSourceBadges: true,
                    selectedCollection: null,
                    onSelectCollection: vi.fn(),
                    onTriggerWebLogin: vi.fn(),
                    onTriggerQrLogin: vi.fn(),
                    onTriggerCookieLogin: vi.fn(),
                    onRefresh: vi.fn(),
                }),
            );
        });

        const mountedCards = container.querySelectorAll('.android-gallery-card').length;
        expect(mountedCards).toBeGreaterThan(0);
        expect(mountedCards).toBeLessThan(60);

        const songSection: StreamingSectionBlock = {
            ...cardSection,
            id: 'soundcloud-feed',
            providerId: 'soundcloud',
            providerLabel: 'SoundCloud',
            items: [],
            songs: Array.from({ length: 500 }, (_, i) => ({
                song: makeSong(i),
                providerId: 'soundcloud',
                providerLabel: 'SoundCloud',
            })),
            totalCount: 500,
        };

        act(() => {
            root.render(
                React.createElement(AndroidStreamingSectionList, {
                    sections: [songSection],
                    columns: 2,
                    layoutMode: 'accordion',
                    expandedCarouselSectionId: null,
                    onExpandedCarouselSectionChange: vi.fn(),
                    hasMiniPlayer: false,
                    useLeftRail: false,
                    showSourceBadges: true,
                    selectedCollection: null,
                    onSelectCollection: vi.fn(),
                    onTriggerWebLogin: vi.fn(),
                    onTriggerQrLogin: vi.fn(),
                    onTriggerCookieLogin: vi.fn(),
                    onRefresh: vi.fn(),
                }),
            );
        });

        const mountedTracks = container.querySelectorAll('.android-track-row').length;
        expect(mountedTracks).toBeGreaterThan(0);
        expect(mountedTracks).toBeLessThan(60);
    });

    it('virtualizes AndroidStreamingSectionList in accordion mode while preserving android-accordion-body', () => {
        const bandcampSection: StreamingSectionBlock = {
            id: 'rec:bandcamp:bandcamp-music-feed',
            providerId: 'bandcamp',
            providerLabel: 'Bandcamp',
            providerMark: { color: '#1da0c3', letter: 'B' },
            title: 'Music Feed',
            items: Array.from({ length: 500 }, (_, i) => ({
                collection: makeCollection(i),
                providerId: 'bandcamp',
                providerLabel: 'Bandcamp',
                providerMark: { color: '#1da0c3', letter: 'B' },
                subtitle: `Artist ${i + 1}`,
                groupTag: 'album',
            })),
            totalCount: 500,
            isLoading: false,
            error: false,
            signedIn: true,
            needsSignIn: false,
        };
        const soundcloudSection: StreamingSectionBlock = {
            id: 'rec:soundcloud:soundcloud-feed',
            providerId: 'soundcloud',
            providerLabel: 'SoundCloud',
            providerMark: { color: '#ff5500', letter: 'S' },
            title: 'Feed',
            items: [],
            songs: Array.from({ length: 500 }, (_, i) => ({
                song: makeSong(i),
                providerId: 'soundcloud',
                providerLabel: 'SoundCloud',
            })),
            totalCount: 500,
            isLoading: false,
            error: false,
            signedIn: true,
            needsSignIn: false,
        };

        act(() => {
            root.render(
                React.createElement(AndroidStreamingSectionList, {
                    sections: [bandcampSection, soundcloudSection],
                    columns: 2,
                    layoutMode: 'accordion',
                    expandedCarouselSectionId: null,
                    onExpandedCarouselSectionChange: vi.fn(),
                    hasMiniPlayer: false,
                    useLeftRail: false,
                    showSourceBadges: true,
                    selectedCollection: null,
                    onSelectCollection: vi.fn(),
                    onTriggerWebLogin: vi.fn(),
                    onTriggerQrLogin: vi.fn(),
                    onTriggerCookieLogin: vi.fn(),
                    onRefresh: vi.fn(),
                }),
            );
        });

        expect(container.querySelectorAll('[data-testid="android-accordion-body"]')).toHaveLength(1);
        const mountedCards = container.querySelectorAll('.android-gallery-card').length;
        expect(mountedCards).toBeGreaterThan(0);
        expect(mountedCards).toBeLessThan(60);

        // WindowedSectionGrid rows must NOT set an explicit inline height (which would stretch cards
        // into the rowGap and push margin-top:auto eyebrows against the next row's cover).
        const grids = Array.from(container.querySelectorAll<HTMLElement>('.android-gallery-grid'));
        expect(grids.length).toBeGreaterThan(1);
        for (const grid of grids) {
            expect(grid.style.height).toBe('');
        }
    });

    it('tracks late-mounted accordion width and real DOM row heights to prevent cross-row overlap', () => {
        const makeSection = (id: string, providerId: 'bandcamp' | 'netease', count: number): StreamingSectionBlock => ({
            id,
            providerId,
            providerLabel: providerId === 'bandcamp' ? 'Bandcamp' : 'NetEase',
            providerMark: { color: '#1da0c3', letter: providerId[0].toUpperCase() },
            title: 'Playlists',
            items: Array.from({ length: count }, (_, i) => ({
                collection: { ...makeCollection(i), providerId },
                providerId,
                providerLabel: providerId === 'bandcamp' ? 'Bandcamp' : 'NetEase',
                providerMark: { color: '#1da0c3', letter: providerId[0].toUpperCase() },
                subtitle: `Creator ${i + 1}`,
                groupTag: 'playlist',
            })),
            totalCount: count,
            isLoading: false,
            error: false,
            signedIn: true,
            needsSignIn: false,
        });

        const baseProps = {
            columns: 5,
            layoutMode: 'accordion' as const,
            expandedCarouselSectionId: null,
            onExpandedCarouselSectionChange: vi.fn(),
            hasMiniPlayer: false,
            useLeftRail: true,
            showSourceBadges: true,
            selectedCollection: null,
            onSelectCollection: vi.fn(),
            onTriggerWebLogin: vi.fn(),
            onTriggerQrLogin: vi.fn(),
            onTriggerCookieLogin: vi.fn(),
            onRefresh: vi.fn(),
        };

        // Start empty (so accordionScrollEl is initially null), then mount accordion mode like real startup.
        act(() => {
            root.render(React.createElement(AndroidStreamingSectionList, { ...baseProps, sections: [] }));
        });

        // Simulate a 1200px tablet grid with tall 324px cards (e.g. Android WebView CJK / scaled system font)
        // and 26px CSS row-gap.
        const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
        const origGetComputedStyle = window.getComputedStyle;
        const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.classList.contains('android-gallery-grid')) {
                return { top: 0, left: 0, right: 1200, bottom: 324, width: 1200, height: 324, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
            }
            return origGetBoundingClientRect.call(this);
        });
        const styleSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
            const base = origGetComputedStyle(el);
            if (el instanceof HTMLElement && el.classList.contains('android-gallery-grid')) {
                return new Proxy(base, {
                    get(target, prop, receiver) {
                        if (prop === 'rowGap') return '26px';
                        const val = Reflect.get(target, prop, receiver);
                        return typeof val === 'function' ? val.bind(target) : val;
                    },
                });
            }
            return base;
        });

        try {
            act(() => {
                root.render(
                    React.createElement(AndroidStreamingSectionList, {
                        ...baseProps,
                        sections: [makeSection('netease-playlists', 'netease', 30), makeSection('bandcamp-albums', 'bandcamp', 10)],
                    }),
                );
            });

            const grids = Array.from(container.querySelectorAll<HTMLElement>('.android-gallery-grid'));
            expect(grids.length).toBeGreaterThanOrEqual(2);
            // Row 0 at 0px, Row 1 at ceil(324 + 26) = 350px (strictly >= 324px card height + 26px gap).
            expect(parseFloat(grids[0].style.top)).toBe(0);
            expect(parseFloat(grids[1].style.top)).toBe(350);
            expect(grids[0].style.height).toBe('');
        } finally {
            rectSpy.mockRestore();
            styleSpy.mockRestore();
        }
    });

    it('stabilizes useAndroidStreamingFeeds return object and auth listener dependencies', () => {
        const feedsSource = readFileSync(
            resolve(process.cwd(), 'src/components/android/useAndroidStreamingFeeds.ts'),
            'utf8',
        );
        const homeSource = readFileSync(
            resolve(process.cwd(), 'src/components/android/AndroidHomeSurface.tsx'),
            'utf8',
        );
        expect(feedsSource).toMatch(/return\s+useMemo\s*\(/);
        expect(homeSource).toContain('const refreshStreamingFeeds = streamingFeeds.refresh;');
        expect(homeSource).toMatch(/\[refreshStreamingFeeds,\s*t\]/);
    });

    it('adds safeBottomPx to computeStreamingBottomPaddingPx while keeping default behavior unchanged', () => {
        expect(computeStreamingBottomPaddingPx({ hasMiniPlayer: true, useLeftRail: false })).toBe(118);
        expect(computeStreamingBottomPaddingPx({ hasMiniPlayer: false, useLeftRail: false })).toBe(58);
        expect(computeStreamingBottomPaddingPx({ hasMiniPlayer: true, useLeftRail: true })).toBe(80);
        expect(computeStreamingBottomPaddingPx({ hasMiniPlayer: false, useLeftRail: true })).toBe(28);

        expect(computeStreamingBottomPaddingPx({ hasMiniPlayer: false, useLeftRail: false, safeBottomPx: 34 })).toBe(92);
        expect(computeStreamingBottomPaddingPx({ hasMiniPlayer: true, useLeftRail: false, safeBottomPx: 33.2 })).toBe(152);
        expect(computeStreamingBottomPaddingPx({ hasMiniPlayer: true, useLeftRail: true, safeBottomPx: 24 })).toBe(104);
        expect(computeStreamingBottomPaddingPx({ hasMiniPlayer: false, useLeftRail: true, safeBottomPx: -10 })).toBe(28);
    });

    it('tracks --android-safe-bottom mutations via useSafeAreaBottomPx and drives virtual list bottom spacers', async () => {
        const rootEl = document.documentElement;
        rootEl.style.setProperty('--android-safe-bottom', '34px');

        try {
            const SafeAreaProbe = () => {
                const safeBottom = useSafeAreaBottomPx();
                return React.createElement('div', { 'data-testid': 'safe-bottom-probe' }, String(safeBottom));
            };

            act(() => {
                root.render(React.createElement(SafeAreaProbe));
            });
            expect(container.querySelector('[data-testid="safe-bottom-probe"]')?.textContent).toBe('34');

            await act(async () => {
                rootEl.style.setProperty('--android-safe-bottom', '48px');
                await Promise.resolve();
            });
            expect(container.querySelector('[data-testid="safe-bottom-probe"]')?.textContent).toBe('48');

            // Local library view spacer incorporates 48px safe-area bottom (58 + 48 = 106px).
            const localSongs = Array.from({ length: 2 }, (_, i) => ({
                id: `local-safe-${i}`,
                importedMetadata: {
                    title: `Track ${i + 1}`,
                    albumName: `Album ${i + 1}`,
                    artistNames: [`Artist ${i + 1}`],
                },
            })) as unknown as React.ComponentProps<typeof AndroidLocalLibraryView>['localSongs'];

            act(() => {
                root.render(
                    React.createElement(AndroidLocalLibraryView, {
                        localSongs,
                        columns: 2,
                        isBusy: false,
                        selectedCollection: null,
                        hasMiniPlayer: false,
                        useLeftRail: false,
                        onSelectCollection: vi.fn(),
                        onImportFolder: vi.fn(),
                        onRescanFolders: vi.fn(),
                    }),
                );
            });
            const localSpacer = container.querySelector<HTMLElement>('[aria-hidden="true"][style*="height: 106px"]');
            expect(localSpacer).not.toBeNull();

            // Streaming single-mode list spacer also incorporates 48px safe-area bottom (118 + 48 = 166px with mini-player).
            const singleSection: StreamingSectionBlock = {
                id: 'bandcamp-safe',
                providerId: 'bandcamp',
                providerLabel: 'Bandcamp',
                providerMark: { color: '#1da0c3', letter: 'B' },
                title: 'Collection',
                items: [
                    {
                        collection: makeCollection(0),
                        providerId: 'bandcamp',
                        providerLabel: 'Bandcamp',
                        providerMark: { color: '#1da0c3', letter: 'B' },
                        subtitle: 'Artist 1',
                        groupTag: 'album',
                    },
                ],
                totalCount: 1,
                isLoading: false,
                error: false,
                signedIn: true,
                needsSignIn: false,
            };

            act(() => {
                root.render(
                    React.createElement(AndroidStreamingSectionList, {
                        sections: [singleSection],
                        columns: 2,
                        layoutMode: 'accordion',
                        expandedCarouselSectionId: null,
                        onExpandedCarouselSectionChange: vi.fn(),
                        hasMiniPlayer: true,
                        useLeftRail: false,
                        showSourceBadges: true,
                        selectedCollection: null,
                        onSelectCollection: vi.fn(),
                        onTriggerWebLogin: vi.fn(),
                        onTriggerQrLogin: vi.fn(),
                        onTriggerCookieLogin: vi.fn(),
                        onRefresh: vi.fn(),
                    }),
                );
            });
            const streamingSpacer = container.querySelector<HTMLElement>('[aria-hidden="true"][style*="height: 166px"]');
            expect(streamingSpacer).not.toBeNull();
        } finally {
            rootEl.style.removeProperty('--android-safe-bottom');
        }
    });

    it('dynamically measures variable status and error pagination rows in AndroidStreamingSectionList', () => {
        const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
        const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.querySelector('[role="alert"]')) {
                return { top: 0, left: 0, right: 360, bottom: 118, width: 360, height: 118, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
            }
            if (this.querySelector('.android-notice')) {
                return { top: 0, left: 0, right: 360, bottom: 88, width: 360, height: 88, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
            }
            return origGetBoundingClientRect.call(this);
        });

        try {
            const baseProps = {
                columns: 2,
                layoutMode: 'accordion' as const,
                expandedCarouselSectionId: null,
                onExpandedCarouselSectionChange: vi.fn(),
                hasMiniPlayer: false,
                useLeftRail: false,
                showSourceBadges: true,
                selectedCollection: null,
                onSelectCollection: vi.fn(),
                onTriggerWebLogin: vi.fn(),
                onTriggerQrLogin: vi.fn(),
                onTriggerCookieLogin: vi.fn(),
                onRefresh: vi.fn(),
            };

            const baseSection: StreamingSectionBlock = {
                id: 'sc-status',
                providerId: 'soundcloud',
                providerLabel: 'SoundCloud',
                providerMark: { color: '#ff5500', letter: 'S' },
                title: 'Feed',
                items: [],
                totalCount: 0,
                isLoading: false,
                error: false,
                signedIn: true,
                needsSignIn: false,
            };

            // Error notice row expands from baseline to measured 118px.
            act(() => {
                root.render(React.createElement(AndroidStreamingSectionList, {
                    ...baseProps,
                    sections: [{ ...baseSection, error: true }],
                }));
            });
            const errorRowWrapper = container.querySelector<HTMLElement>('[role="alert"]')?.closest<HTMLElement>('[data-section-id="sc-status"]');
            expect(errorRowWrapper).not.toBeNull();
            expect(parseFloat(errorRowWrapper!.style.height)).toBeGreaterThanOrEqual(118);

            // Loading notice row expands to measured 88px.
            act(() => {
                root.render(React.createElement(AndroidStreamingSectionList, {
                    ...baseProps,
                    sections: [{ ...baseSection, isLoading: true }],
                }));
            });
            const loadingRowWrapper = container.querySelector<HTMLElement>('.android-notice')?.parentElement?.parentElement;
            expect(loadingRowWrapper).not.toBeNull();
            expect(parseFloat(loadingRowWrapper!.style.height)).toBeGreaterThanOrEqual(88);

            // Empty notice row expands to measured 88px.
            act(() => {
                root.render(React.createElement(AndroidStreamingSectionList, {
                    ...baseProps,
                    sections: [baseSection],
                }));
            });
            const emptyRowWrapper = container.querySelector<HTMLElement>('.android-notice')?.parentElement?.parentElement;
            expect(emptyRowWrapper).not.toBeNull();
            expect(parseFloat(emptyRowWrapper!.style.height)).toBeGreaterThanOrEqual(88);

            // Error pagination-footer row expands to measured 118px.
            act(() => {
                root.render(React.createElement(AndroidStreamingSectionList, {
                    ...baseProps,
                    sections: [{
                        ...baseSection,
                        songs: [{ song: makeSong(0) }],
                        totalCount: 10,
                        moreError: true,
                    }],
                }));
            });
            const retryFooterWrapper = container.querySelector<HTMLElement>('[data-testid="android-feed-more-retry-btn"]')
                ?.closest<HTMLElement>('[data-section-id="sc-status"]');
            expect(retryFooterWrapper).not.toBeNull();
            expect(parseFloat(retryFooterWrapper!.style.height)).toBeGreaterThanOrEqual(118);
        } finally {
            rectSpy.mockRestore();
        }
    });

    it('measures AndroidCollectionDetail hero height dynamically and preserves safe-bottom clearance in both modes', async () => {
        const rootEl = document.documentElement;
        rootEl.style.setProperty('--android-safe-bottom', '34px');
        const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
        const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.classList.contains('android-detail-hero')) {
                return { top: 0, left: 0, right: 328, bottom: 224, width: 328, height: 224, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
            }
            return origGetBoundingClientRect.call(this);
        });

        try {
            const localSongs = Array.from({ length: 3 }, (_, i) => ({
                id: `detail-song-${i}`,
                importedMetadata: {
                    title: `Detail Track ${i + 1}`,
                    albumName: 'Long Bilingual Album Title 深夜书房',
                    artistNames: [`Artist ${i + 1}`],
                },
            })) as unknown as React.ComponentProps<typeof AndroidCollectionDetail>['localSongs'];

            const localCollection: ProviderCollection = {
                id: 'local_all_songs',
                providerId: 'local',
                type: 'local_all',
                name: 'Very Long Bilingual Collection Title 深夜书房纯音乐精选集',
                trackCount: 3,
            };

            await act(async () => {
                root.render(
                    React.createElement(AndroidCollectionDetail, {
                        collection: localCollection,
                        providerId: 'local',
                        localSongs,
                        isSplitPane: false,
                        onPlaySong: vi.fn(),
                        onClose: vi.fn(),
                    }),
                );
                await Promise.resolve();
            });

            // Row 0 wrapper height reflects measured hero height (224px >= 206px), preventing overlap with track 0.
            const heroWrapper = container.querySelector<HTMLElement>('.android-detail-hero')?.parentElement;
            expect(heroWrapper).not.toBeNull();
            expect(parseFloat(heroWrapper!.style.height)).toBe(224);

            // Virtualized footer row includes 144 + 34 = 178px safe-area clearance.
            const listRows = Array.from(container.querySelectorAll<HTMLElement>('.android-scroll div[class*="px-[var(--android-gutter"]'));
            const footerRow = listRows[listRows.length - 1];
            expect(footerRow).not.toBeUndefined();
            expect(parseFloat(footerRow.style.height)).toBe(178);

            // Empty (non-virtualized) fallback container uses calc(var(--folia-safe-bottom) + 144px).
            await act(async () => {
                root.render(
                    React.createElement(AndroidCollectionDetail, {
                        collection: { ...localCollection, id: 'local_all_empty', trackCount: 0 },
                        providerId: 'local',
                        localSongs: [],
                        isSplitPane: false,
                        onPlaySong: vi.fn(),
                        onClose: vi.fn(),
                    }),
                );
                await Promise.resolve();
            });
            const fallbackScroll = container.querySelector<HTMLElement>('.android-detail .android-scroll');
            expect(fallbackScroll).not.toBeNull();
            expect(fallbackScroll!.style.paddingBottom).toBe('calc(var(--folia-safe-bottom) + 144px)');
        } finally {
            rectSpy.mockRestore();
            rootEl.style.removeProperty('--android-safe-bottom');
        }
    });

    it('dynamically measures wrapped single-mode section-head height above 52px so first card row never overlaps', () => {
        const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
        const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.querySelector('.android-section-head')) {
                return { top: 0, left: 0, right: 358, bottom: 84, width: 358, height: 84, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
            }
            return origGetBoundingClientRect.call(this);
        });

        try {
            const wrappedSection: StreamingSectionBlock = {
                id: 'bandcamp-long-title',
                providerId: 'bandcamp',
                providerLabel: 'Bandcamp',
                providerMark: { color: '#1da0c3', letter: 'B' },
                title: 'Very Long Wrapped Section Title That Exceeds Single Line Height On 390px Portrait',
                items: Array.from({ length: 4 }, (_, i) => ({
                    collection: makeCollection(i),
                    providerId: 'bandcamp',
                    providerLabel: 'Bandcamp',
                    providerMark: { color: '#1da0c3', letter: 'B' },
                    subtitle: `Artist ${i + 1}`,
                    groupTag: 'album',
                })),
                totalCount: 4,
                isLoading: false,
                error: false,
                signedIn: true,
                needsSignIn: false,
            };

            act(() => {
                root.render(
                    React.createElement(AndroidStreamingSectionList, {
                        sections: [wrappedSection],
                        columns: 2,
                        layoutMode: 'accordion',
                        expandedCarouselSectionId: null,
                        onExpandedCarouselSectionChange: vi.fn(),
                        hasMiniPlayer: false,
                        useLeftRail: false,
                        showSourceBadges: true,
                        selectedCollection: null,
                        onSelectCollection: vi.fn(),
                        onTriggerWebLogin: vi.fn(),
                        onTriggerQrLogin: vi.fn(),
                        onTriggerCookieLogin: vi.fn(),
                        onRefresh: vi.fn(),
                    }),
                );
            });

            const headRow = container.querySelector<HTMLElement>('[data-testid="android-source-section-bandcamp"]');
            expect(headRow).not.toBeNull();
            expect(parseFloat(headRow!.style.height)).toBe(84);

            const firstCardRow = container.querySelector<HTMLElement>('.android-gallery-grid')?.parentElement;
            expect(firstCardRow).not.toBeNull();
            const topOffset = parseFloat(firstCardRow!.style.top || '0')
                || Number(firstCardRow!.style.transform.match(/translateY\(([-\d.]+)px\)/)?.[1] ?? '0');
            expect(topOffset).toBeGreaterThanOrEqual(84);
        } finally {
            rectSpy.mockRestore();
        }
    });

    it('binds singleScrollRef on carousel overview container so songs-only FeedSongList attaches scroll windowing', () => {
        const cardSection: StreamingSectionBlock = {
            id: 'netease-playlists',
            providerId: 'netease',
            providerLabel: 'NetEase',
            providerMark: { color: '#e60026', letter: 'N' },
            title: 'Playlists',
            items: [
                {
                    collection: { ...makeCollection(0), providerId: 'netease' },
                    providerId: 'netease',
                    providerLabel: 'NetEase',
                    providerMark: { color: '#e60026', letter: 'N' },
                    subtitle: 'Creator',
                    groupTag: 'playlist',
                },
            ],
            totalCount: 1,
            isLoading: false,
            error: false,
            signedIn: true,
            needsSignIn: false,
        };
        const soundcloudFeedSection: StreamingSectionBlock = {
            id: 'rec:soundcloud:soundcloud-feed',
            providerId: 'soundcloud',
            providerLabel: 'SoundCloud',
            providerMark: { color: '#ff5500', letter: 'S' },
            title: 'Feed',
            items: [],
            songs: Array.from({ length: 120 }, (_, i) => ({
                song: makeSong(i),
                subtitle: `Artist ${i + 1} posted`,
            })),
            totalCount: 120,
            isLoading: false,
            error: false,
            signedIn: true,
            needsSignIn: false,
        };

        let scrollTop = 0;
        const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
        const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.getAttribute('data-layout-mode') === 'carousel') {
                return { top: 0, left: 0, right: 390, bottom: 600, width: 390, height: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
            }
            if (this.getAttribute('data-testid') === `android-feed-track-list-${soundcloudFeedSection.id}`) {
                return { top: -scrollTop, left: 0, right: 390, bottom: 120 * 66 - scrollTop, width: 390, height: 120 * 66, x: 0, y: -scrollTop, toJSON: () => ({}) } as DOMRect;
            }
            return origGetBoundingClientRect.call(this);
        });

        try {
            act(() => {
                root.render(
                    React.createElement(AndroidStreamingSectionList, {
                        sections: [cardSection, soundcloudFeedSection],
                        columns: 2,
                        layoutMode: 'carousel',
                        expandedCarouselSectionId: null,
                        onExpandedCarouselSectionChange: vi.fn(),
                        hasMiniPlayer: false,
                        useLeftRail: false,
                        showSourceBadges: true,
                        selectedCollection: null,
                        onSelectCollection: vi.fn(),
                        onTriggerWebLogin: vi.fn(),
                        onTriggerQrLogin: vi.fn(),
                        onTriggerCookieLogin: vi.fn(),
                        onRefresh: vi.fn(),
                    }),
                );
            });

            const carouselScroller = container.querySelector<HTMLElement>('[data-layout-mode="carousel"]');
            expect(carouselScroller).not.toBeNull();
            Object.defineProperty(carouselScroller!, 'clientHeight', { value: 600, configurable: true });

            const initialRows = container.querySelectorAll('[data-testid="android-feed-track-row"]');
            expect(initialRows.length).toBeGreaterThan(0);
            expect(initialRows.length).toBeLessThan(40);
            expect(initialRows[0]?.getAttribute('data-song-id')).toBe('song-0');

            // Dispatch scroll on carousel outer container -> FeedSongList updates visible window via singleScrollRef.
            scrollTop = 30 * 66;
            act(() => {
                carouselScroller!.dispatchEvent(new Event('scroll'));
            });

            const scrolledRows = Array.from(container.querySelectorAll('[data-testid="android-feed-track-row"]'));
            expect(scrolledRows.length).toBeGreaterThan(0);
            expect(scrolledRows.some(row => row.getAttribute('data-song-id') === 'song-30')).toBe(true);
            expect(scrolledRows.some(row => row.getAttribute('data-song-id') === 'song-0')).toBe(false);
        } finally {
            rectSpy.mockRestore();
        }
    });
});
