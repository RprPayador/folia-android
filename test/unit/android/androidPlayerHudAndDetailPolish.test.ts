// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState, type SongResult } from '../../../src/types';
import type { ProviderCollection } from '../../../src/types/onlineMusic';
import { AndroidPlayerOverlay, AndroidScrubber } from '../../../src/components/android/AndroidPlayerOverlay';
import { AndroidCollectionDetail } from '../../../src/components/android/AndroidCollectionDetail';
import { AndroidStreamingSectionList } from '../../../src/components/android/AndroidStreamingSectionList';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';
import type { StreamingCardItem, StreamingSectionBlock } from '../../../src/components/android/useAndroidStreamingFeeds';
import * as bandcampMusicFeed from '../../../src/components/android/useBandcampMusicFeed';
import { omni } from '../../../src/services/onlineMusic/omni';

// Unit tests covering Android player HUD proportions, scrubber hit target & drag feedback,
// queue drawer rows & drag handle, collection detail sticky header & load-more label,
// and Bandcamp manual pagination outlined button styling.

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal<typeof import('react-i18next')>();
    return {
        ...actual,
        useTranslation: () => ({ t: (key: string) => key }),
    };
});

const makeSong = (id: string, durationMs = 215000): SongResult => ({
    id,
    name: `Track ${id}`,
    artists: [{ name: `Artist ${id}` }],
    album: { name: `Album ${id}`, picUrl: `https://covers.example.com/${id}.jpg` },
    durationMs,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
} as unknown as SongResult);

const setViewportSize = (width: number, height: number) => {
    Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true });
    Object.defineProperty(window, 'innerHeight', { value: height, configurable: true, writable: true });
    window.dispatchEvent(new Event('resize'));
};

describe('Android player HUD, scrubber, queue drawer, detail view & manual pagination polish', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        Object.defineProperty(container, 'clientWidth', { value: 390, configurable: true });
        Object.defineProperty(container, 'clientHeight', { value: 844, configurable: true });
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
                                width: 390,
                                height: 680,
                                top: 0,
                                left: 0,
                                bottom: 680,
                                right: 390,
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

        vi.stubGlobal('ResizeObserver', MockResizeObserver);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        useAndroidUiStore.setState({
            isQueueSheetOpen: false,
            isStylePickerOpen: false,
            isQualityPickerOpen: false,
            stageStyle: 'auto',
            keepScreenOn: false,
        });
        document.documentElement.style.removeProperty('--folia-safe-bottom');
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('keeps AndroidScrubber at 44px hit height in compact mode and toggles scrubbing bubble & state cleanly', () => {
        const currentTime = motionValue(30);
        const onSeek = vi.fn();

        act(() => {
            root.render(
                React.createElement(AndroidScrubber, {
                    currentTime,
                    safeDuration: 200,
                    onSeek,
                    seekLabel: 'Seek',
                    compact: true,
                }),
            );
        });

        const scrubber = container.querySelector('.android-scrubber') as HTMLDivElement;
        const input = container.querySelector('.android-scrubber-input') as HTMLInputElement;
        const bubble = container.querySelector('[data-testid="android-scrubber-bubble"]') as HTMLSpanElement;

        expect(scrubber).not.toBeNull();
        expect(scrubber.className).toContain('h-11');
        expect(scrubber.dataset.scrubbing).toBe('false');
        expect(bubble.dataset.visible).toBe('false');
        expect(bubble.textContent).toBe('0:30');

        // Simulate dragging via range input change event.
        act(() => {
            const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            nativeSetter?.call(input, '95');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });

        expect(scrubber.dataset.scrubbing).toBe('true');
        expect(bubble.dataset.visible).toBe('true');
        expect(bubble.textContent).toBe('1:35');

        // Release pointer commits seek and resets scrubbing state.
        act(() => {
            input.dispatchEvent(new Event('pointerup', { bubbles: true }));
        });

        expect(onSeek).toHaveBeenCalledWith(95);
        expect(scrubber.dataset.scrubbing).toBe('false');
        expect(bubble.dataset.visible).toBe('false');
    });

    it('uses distinct 54px play button vs 44px skip buttons on phone-landscape and zero-truncation action tiles on phone-portrait', () => {
        const song = makeSong('1');
        const currentTime = motionValue(12);
        const baseProps: React.ComponentProps<typeof AndroidPlayerOverlay> = {
            currentSong: song,
            coverUrl: null,
            playerState: PlayerState.PAUSED,
            currentTime,
            duration: 215,
            loopMode: 'all',
            isLiked: false,
            visualizerMode: 'monet',
            audioQuality: 'high',
            playQueue: [song, makeSong('2', 180000)],
            onBack: vi.fn(),
            onTogglePlay: vi.fn(),
            onPrevTrack: vi.fn(),
            onNextTrack: vi.fn(),
            onSeek: vi.fn(),
            onToggleLoop: vi.fn(),
            onToggleLike: vi.fn(),
            onVisualizerModeChange: vi.fn(),
            onAudioQualityChange: vi.fn(),
            onPlaySong: vi.fn(),
            onOpenLattice: vi.fn(),
            onOpenSettings: vi.fn(),
        };

        setViewportSize(844, 390);
        act(() => {
            root.render(React.createElement(AndroidPlayerOverlay, baseProps));
        });

        const playBtn = container.querySelector('[data-testid="android-player-toggle-play"]') as HTMLButtonElement;
        const prevBtn = container.querySelector('button[aria-label="android.actions.previous"]') as HTMLButtonElement;
        const settingsBtn = container.querySelector('button[aria-label="android.actions.settings"]') as HTMLButtonElement;
        expect(playBtn.className).toContain('h-[54px]');
        expect(playBtn.className).toContain('w-[54px]');
        expect(prevBtn.className).toContain('h-11');
        expect(settingsBtn.className).toContain('active:scale-95');

        // Switch to phone-portrait and verify 4-column bottom action bar avoids single-line truncate clipping.
        setViewportSize(390, 844);
        act(() => {
            root.render(React.createElement(AndroidPlayerOverlay, { ...baseProps, key: 'portrait' }));
        });

        const latticeLabel = container.querySelector('[data-testid="android-player-lattice-btn"] span') as HTMLSpanElement;
        expect(latticeLabel).not.toBeNull();
        expect(latticeLabel.className).not.toContain('truncate');
        expect(latticeLabel.className).toContain('break-words');
    });

    it('renders queue drawer drag handle, 40x40 artwork thumbnail, track duration, and active playing icon', () => {
        const song1 = makeSong('1', 215000);
        const song2 = makeSong('2', 185000);
        const currentTime = motionValue(12);
        setViewportSize(844, 390);
        useAndroidUiStore.setState({ isQueueSheetOpen: true });

        act(() => {
            root.render(
                React.createElement(AndroidPlayerOverlay, {
                    currentSong: song1,
                    coverUrl: null,
                    playerState: PlayerState.PLAYING,
                    currentTime,
                    duration: 215,
                    loopMode: 'off',
                    isLiked: false,
                    visualizerMode: 'monet',
                    audioQuality: 'high',
                    playQueue: [song1, song2],
                    onBack: vi.fn(),
                    onTogglePlay: vi.fn(),
                    onPrevTrack: vi.fn(),
                    onNextTrack: vi.fn(),
                    onSeek: vi.fn(),
                    onToggleLoop: vi.fn(),
                    onToggleLike: vi.fn(),
                    onVisualizerModeChange: vi.fn(),
                    onAudioQualityChange: vi.fn(),
                    onPlaySong: vi.fn(),
                }),
            );
        });

        expect(container.querySelector('[data-testid="android-queue-drag-handle"]')).not.toBeNull();
        const rows = container.querySelectorAll('[data-testid="android-queue-row"]');
        expect(rows.length).toBeGreaterThanOrEqual(2);
        expect(rows[0].getAttribute('aria-current')).toBe('true');
        expect(rows[0].querySelector('[data-testid="android-queue-playing-icon"]')).not.toBeNull();
        expect(rows[0].querySelector('[data-testid="android-queue-row-thumb"]')?.className).toContain('h-10 w-10');
        expect(rows[0].querySelector('[data-testid="android-queue-row-duration"]')?.textContent).toBe('3:35');
        expect(rows[1].querySelector('[data-testid="android-queue-row-duration"]')?.textContent).toBe('3:05');
    });

    it('shows loadMore label on AndroidCollectionDetail pagination button, keeps refresh label on header, and reveals sticky title on scroll', async () => {
        type CollectionTrackItems = Awaited<ReturnType<typeof omni.getCollectionTracks>>['items'];
        const tracks = Array.from({ length: 3 }, (_, idx) => makeSong(`t-${idx + 1}`)) as unknown as CollectionTrackItems;
        vi.spyOn(omni, 'getCollectionTracks').mockResolvedValue({
            items: tracks,
            total: 40,
            hasMore: true,
            nextOffset: 3,
        });
        vi.spyOn(omni, 'getProviderLabel').mockReturnValue('Netease');
        vi.spyOn(omni, 'getProviderMark').mockReturnValue({ color: '#e60026', letter: 'N' });

        const collection: ProviderCollection = {
            id: 'pl-1',
            providerId: 'netease',
            type: 'playlist',
            name: 'Midnight Ambient Collection',
            trackCount: 40,
        };

        await act(async () => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection,
                    providerId: 'netease',
                    isSplitPane: false,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
            await Promise.resolve();
        });

        const refreshBtn = container.querySelector('button[aria-label="android.actions.refresh"]');
        expect(refreshBtn).not.toBeNull();
        // Footer pagination button renders loadMore label instead of refresh label.
        expect(container.textContent).toContain('android.streaming.loadMore');
        expect(container.textContent).not.toContain('android.actions.refresh');

        const stickyTitle = container.querySelector('[data-testid="android-collection-sticky-title"]') as HTMLDivElement;
        expect(stickyTitle).not.toBeNull();
        expect(stickyTitle.textContent).toBe('Midnight Ambient Collection');
        expect(stickyTitle.getAttribute('aria-hidden')).toBe('true');

        // Scroll past the hero threshold to reveal the sticky header title.
        const scrollEl = container.querySelector('.android-scroll') as HTMLDivElement;
        expect(scrollEl).not.toBeNull();
        act(() => {
            Object.defineProperty(scrollEl, 'scrollTop', { value: 260, configurable: true });
            scrollEl.dispatchEvent(new Event('scroll', { bubbles: false }));
        });
        expect(stickyTitle.getAttribute('aria-hidden')).toBe('false');

        // Verify source uses loadMore instead of refreshLabel for pagination button and safe-bottom on non-list container.
        const detailSrc = readFileSync(
            resolve(process.cwd(), 'src/components/android/AndroidCollectionDetail.tsx'),
            'utf8',
        );
        expect(detailSrc).toContain("t('android.streaming.loadMore')");
        expect(detailSrc).toContain('var(--android-gutter');
        expect(detailSrc).toContain('var(--folia-safe-bottom');
    });

    it('applies outlined button styling to Bandcamp manual load-more buttons while preserving strict manual semantics', () => {
        const cardItem: StreamingCardItem = {
            collection: {
                id: 'bc:a:1',
                providerId: 'bandcamp',
                type: 'album',
                name: 'Release 1',
                trackCount: 6,
                artists: [{ id: 'a1', name: 'Artist 1' }],
            },
            providerId: 'bandcamp',
            providerLabel: 'Bandcamp',
            providerMark: { color: '#1da0c3', letter: 'B' },
            subtitle: 'Artist 1',
            groupTag: 'album',
        };
        const section: StreamingSectionBlock = {
            id: `rec:bandcamp:${bandcampMusicFeed.MUSIC_FEED_SECTION}`,
            providerId: 'bandcamp',
            providerLabel: 'Bandcamp',
            providerMark: { color: '#1da0c3', letter: 'B' },
            title: 'Music Feed',
            items: [cardItem],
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
        };

        act(() => {
            root.render(
                React.createElement(AndroidStreamingSectionList, {
                    sections: [section],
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
                    onRefreshProvider: vi.fn(),
                    onLoadMoreExplore: vi.fn(),
                }),
            );
        });

        const loadMoreBtn = container.querySelector('[data-testid="android-load-more-btn"]') as HTMLButtonElement;
        expect(loadMoreBtn).not.toBeNull();
        expect(loadMoreBtn.className).toContain('android-chrome-button');
        expect(loadMoreBtn.className).toContain('is-outlined');

        const css = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
        expect(css).toContain('.android-scrubber-input {\n    touch-action: none;');
        expect(css).toContain('.android-chrome-button.is-outlined {');
        expect(css).toContain('border: 1px solid var(--android-rule);');
        expect(css).toContain('background: var(--android-fill-soft);');
    });

    it('applies top and right safe-area insets directly on split-pane AndroidCollectionDetail surface and renders aligned detail header', async () => {
        vi.spyOn(omni, 'getCollectionTracks').mockResolvedValue({
            items: [makeSong('split-1')] as unknown as Awaited<ReturnType<typeof omni.getCollectionTracks>>['items'],
            total: 1,
            hasMore: false,
            nextOffset: 1,
        });
        vi.spyOn(omni, 'getProviderLabel').mockReturnValue('Netease');
        vi.spyOn(omni, 'getProviderMark').mockReturnValue({ color: '#e60026', letter: 'N' });

        const collection: ProviderCollection = {
            id: 'pl-split',
            providerId: 'netease',
            type: 'playlist',
            name: 'Split Safe-Area Playlist',
            trackCount: 1,
        };

        await act(async () => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection,
                    providerId: 'netease',
                    isSplitPane: true,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
            await Promise.resolve();
        });

        const detail = container.querySelector<HTMLElement>('[data-testid="android-collection-detail"]');
        const header = container.querySelector<HTMLElement>('[data-testid="android-collection-detail-header"]');
        expect(detail).not.toBeNull();
        expect(detail?.className).toContain('is-split');
        expect(detail?.style.paddingTop).toBe('var(--folia-safe-top)');
        expect(detail?.style.paddingRight).toBe('var(--folia-safe-right)');
        expect(detail?.style.paddingLeft).toBe('');
        expect(header).not.toBeNull();
        expect(header?.className).toContain('android-detail-header');
    });
});
