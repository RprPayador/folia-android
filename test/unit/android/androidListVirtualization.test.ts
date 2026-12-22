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
import { AndroidLocalLibraryView } from '../../../src/components/android/AndroidHomeSections';
import { AndroidStreamingSectionList, FeedTrackRow } from '../../../src/components/android/AndroidStreamingSectionList';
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
});
