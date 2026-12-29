// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState, type SongResult } from '../../../src/types';
import type { ProviderCollection } from '../../../src/types/onlineMusic';
import { AndroidPlayerOverlay, AndroidScrubber } from '../../../src/components/android/AndroidPlayerOverlay';
import { AndroidCollectionDetail } from '../../../src/components/android/AndroidCollectionDetail';
import { AndroidStreamingSectionList } from '../../../src/components/android/AndroidStreamingSectionList';
import { StreamingVirtualListRow, buildSectionContentVirtualRows } from '../../../src/components/android/StreamingVirtualRows';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';
import type { StreamingCardItem, StreamingSectionBlock } from '../../../src/components/android/useAndroidStreamingFeeds';
import * as bandcampMusicFeed from '../../../src/components/android/useBandcampMusicFeed';
import { omni } from '../../../src/services/onlineMusic/omni';
import enLocale from '../../../src/i18n/locales/en';
import zhCnLocale from '../../../src/i18n/locales/zh-CN';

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
        expect(bubble.className).not.toContain('shadow-[');
        expect(bubble.textContent).toBe('0:30');

        // Simulate dragging via pointerdown + range input change event.
        act(() => {
            input.dispatchEvent(new Event('pointerdown', { bubbles: true }));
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
        const queueSheet = container.querySelector('[data-testid="android-queue-sheet"]');
        expect(queueSheet?.querySelector('.android-scroll.android-sheet-scroll-fade')).not.toBeNull();
        const rows = container.querySelectorAll('[data-testid="android-queue-row"]');
        expect(rows.length).toBeGreaterThanOrEqual(2);
        expect(rows[0].getAttribute('aria-current')).toBe('true');
        const activeIndicator = rows[0].querySelector<HTMLElement>('.android-queue-row-indicator');
        const activeTitle = rows[0].querySelector<HTMLElement>('.android-queue-row-title');
        expect(activeIndicator).not.toBeNull();
        expect(activeTitle).not.toBeNull();
        expect(activeIndicator?.style.color).toBe('');
        expect(activeTitle?.style.color).toBe('');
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

    // 主人已定稿 2A，禁止改版：Music Feed / Discover 加载更多必须为通栏细线文字收口行
    it('applies 2A full-width hairline load-more rule in accordion and virtual rows while preserving strict manual semantics', () => {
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
        expect(loadMoreBtn.className).toContain('android-load-more-rule');
        expect(loadMoreBtn.className).not.toContain('is-outlined');
        expect(loadMoreBtn.className).not.toContain('android-chrome-button');

        // Verify virtual list pagination-footer row also renders 2A full-width hairline rule
        const virtualRows = buildSectionContentVirtualRows(section, 2, 360, false);
        const footerIndex = virtualRows.findIndex(r => r.kind === 'pagination-footer');
        expect(footerIndex).toBeGreaterThanOrEqual(0);

        act(() => {
            root.render(
                React.createElement(StreamingVirtualListRow, {
                    index: footerIndex,
                    style: {},
                    ariaAttributes: { 'aria-posinset': footerIndex + 1, 'aria-setsize': virtualRows.length, role: 'listitem' },
                    rows: virtualRows,
                    currentTrackKey: null,
                    selectedCollection: null,
                    onPlaySectionSong: vi.fn(),
                    onSelectCollection: vi.fn(),
                    onLoadMoreSection: vi.fn(),
                    onMeasureRowHeight: vi.fn(),
                    renderSectionHead: () => null,
                    onTriggerWebLogin: vi.fn(),
                    onTriggerQrLogin: vi.fn(),
                    onTriggerCookieLogin: vi.fn(),
                    onRefresh: vi.fn(),
                    onRefreshProvider: vi.fn(),
                }),
            );
        });

        const virtualLoadMoreBtn = container.querySelector('[data-testid="android-load-more-btn"]') as HTMLButtonElement;
        expect(virtualLoadMoreBtn).not.toBeNull();
        expect(virtualLoadMoreBtn.className).toContain('android-load-more-rule');
        expect(virtualLoadMoreBtn.className).not.toContain('is-outlined');
        expect(virtualLoadMoreBtn.className).not.toContain('android-chrome-button');

        const css = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
        expect(css).toContain('.android-scrubber-input {\n    touch-action: none;');

        const ruleBlock = css.match(/\.android-load-more-rule\s*\{[^}]*\}/)?.[0] ?? '';
        const rulePseudoBlock = css.match(/\.android-load-more-rule::before,\s*\.android-load-more-rule::after\s*\{[^}]*\}/)?.[0] ?? '';
        expect(ruleBlock).toContain('width: 100%;');
        expect(ruleBlock).toContain('min-height: 44px;');
        expect(ruleBlock).toContain('background: transparent;');
        expect(ruleBlock).toContain('border: none;');
        expect(rulePseudoBlock).toContain('height: 1px;');
        expect(rulePseudoBlock).toContain('background: var(--android-hairline);');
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

    it('unifies drag handle, padding, safe-bottom, and compact landscape 88dvh dual-column layout across all 3 player bottom sheets', () => {
        const song = makeSong('1', 215000);
        const currentTime = motionValue(12);
        const baseProps: React.ComponentProps<typeof AndroidPlayerOverlay> = {
            currentSong: song,
            coverUrl: null,
            playerState: PlayerState.PAUSED,
            currentTime,
            duration: 215,
            loopMode: 'off',
            isLiked: false,
            visualizerMode: 'classic',
            audioQuality: 'high',
            playQueue: [song],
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
            onSelectThemeMode: vi.fn(),
            onGenerateTheme: vi.fn(),
            onOpenThemePark: vi.fn(),
        };

        setViewportSize(844, 390);

        // 1) Lyric style sheet: drag handle, unified padding, 88dvh cap, dual-column layout, ui.aiTheme label.
        useAndroidUiStore.setState({ isStylePickerOpen: true, isQualityPickerOpen: false, isQueueSheetOpen: false });
        act(() => {
            root.render(React.createElement(AndroidPlayerOverlay, baseProps));
        });
        const styleSheet = container.querySelector('[data-testid="android-lyric-style-sheet"]') as HTMLElement | null;
        expect(styleSheet).not.toBeNull();
        expect(styleSheet?.className).toContain('px-5 pt-2');
        expect(styleSheet?.className).toContain('sm:max-w-2xl');
        expect(styleSheet?.className).not.toMatch(/(?:^|\s)max-w-2xl(?:\s|$)/);
        expect(styleSheet?.className).toContain('max-h-[min(88dvh,calc(100dvh-1rem))]');
        expect(styleSheet?.style.paddingBottom).toBe('calc(var(--folia-safe-bottom, 0px) + 16px)');
        expect(styleSheet?.querySelector('[data-testid="android-sheet-drag-handle"]')).not.toBeNull();
        expect(styleSheet?.querySelector('[data-testid="android-lyric-style-body"]')?.getAttribute('data-layout')).toBe('landscape-dual');
        expect(styleSheet?.textContent).toContain('ui.aiTheme');
        expect(styleSheet?.textContent).not.toContain('player.aiTheme');
        const compactGenerateBtn = styleSheet?.querySelector('[data-testid="android-player-generate-theme-btn"]') as HTMLButtonElement | null;
        const compactThemeParkBtn = styleSheet?.querySelector('[data-testid="android-player-theme-park-btn"]') as HTMLButtonElement | null;
        expect(compactGenerateBtn?.className).toContain('min-h-[44px]');
        expect(compactThemeParkBtn?.className).toContain('min-h-[44px]');
        expect(compactThemeParkBtn?.parentElement?.className).toContain('grid-cols-1');
        expect(compactThemeParkBtn?.parentElement?.className).not.toContain('grid-cols-2');

        // 2) Quality sheet: drag handle, unified padding, 88dvh cap, sm:max-w-sm edge-to-edge on narrow screens.
        useAndroidUiStore.setState({ isStylePickerOpen: false, isQualityPickerOpen: true, isQueueSheetOpen: false });
        act(() => {
            root.render(React.createElement(AndroidPlayerOverlay, baseProps));
        });
        const qualitySheet = container.querySelector('[data-testid="android-quality-sheet"]') as HTMLElement | null;
        expect(qualitySheet).not.toBeNull();
        expect(qualitySheet?.className).toContain('px-5 pt-2');
        expect(qualitySheet?.className).toContain('sm:max-w-sm');
        expect(qualitySheet?.className).not.toMatch(/(?:^|\s)max-w-sm(?:\s|$)/);
        expect(qualitySheet?.className).toContain('max-h-[min(88dvh,calc(100dvh-1rem))]');
        expect(qualitySheet?.style.paddingBottom).toBe('calc(var(--folia-safe-bottom, 0px) + 16px)');
        expect(qualitySheet?.querySelector('[data-testid="android-sheet-drag-handle"]')).not.toBeNull();

        // 3) Queue sheet: preserves android-queue-drag-handle, unified padding, 88dvh cap, sm:max-w-lg.
        useAndroidUiStore.setState({ isStylePickerOpen: false, isQualityPickerOpen: false, isQueueSheetOpen: true });
        act(() => {
            root.render(React.createElement(AndroidPlayerOverlay, baseProps));
        });
        const queueSheet = container.querySelector('[data-testid="android-queue-sheet"]') as HTMLElement | null;
        expect(queueSheet).not.toBeNull();
        expect(queueSheet?.className).toContain('px-5 pt-2');
        expect(queueSheet?.className).toContain('sm:max-w-lg');
        expect(queueSheet?.className).not.toMatch(/(?:^|\s)max-w-lg(?:\s|$)/);
        expect(queueSheet?.className).toContain('max-h-[min(88dvh,calc(100dvh-1rem))]');
        expect(queueSheet?.style.paddingBottom).toBe('calc(var(--folia-safe-bottom, 0px) + 16px)');
        expect(queueSheet?.querySelector('[data-testid="android-queue-drag-handle"]')).not.toBeNull();

        // 4) Portrait stacked LyricStyleSheet keeps sm:max-w-lg and 2-column theme action row.
        setViewportSize(390, 844);
        useAndroidUiStore.setState({ isStylePickerOpen: true, isQualityPickerOpen: false, isQueueSheetOpen: false });
        act(() => {
            root.render(React.createElement(AndroidPlayerOverlay, { ...baseProps, key: 'portrait-style-sheet' }));
        });
        const portraitStyleSheet = container.querySelector('[data-testid="android-lyric-style-sheet"]') as HTMLElement | null;
        expect(portraitStyleSheet?.className).toContain('sm:max-w-lg');
        expect(portraitStyleSheet?.className).not.toMatch(/(?:^|\s)max-w-lg(?:\s|$)/);
        const portraitThemeParkBtn = portraitStyleSheet?.querySelector('[data-testid="android-player-theme-park-btn"]') as HTMLButtonElement | null;
        expect(portraitThemeParkBtn?.parentElement?.className).toContain('grid-cols-2');

        // 5) Landscape action strip CSS uses dynamic overflow classes and >=18px right padding instead of static mask.
        const css = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
        const baseStripBlock = css.match(/\.android-landscape-actions-strip\s*\{[^}]*\}/)?.[0] ?? '';
        expect(baseStripBlock).toContain('padding-right: 18px;');
        expect(baseStripBlock).not.toContain('mask-image:');
        expect(css).toContain('.android-landscape-actions-strip.has-overflow-right');
        expect(css).toContain('.android-landscape-actions-strip.has-overflow-left');
        expect(css).toContain('.android-landscape-actions-strip.has-overflow-left.has-overflow-right');
    });

    it('resolves every static t() key in AndroidPlayerOverlay.tsx and player submodules against en.ts and zh-CN.ts locales', () => {
        const playerDir = resolve(process.cwd(), 'src/components/android/player');
        const playerModuleFiles = readdirSync(playerDir)
            .filter(name => name.endsWith('.ts') || name.endsWith('.tsx'))
            .sort()
            .map(name => resolve(playerDir, name));
        const overlaySrc = [
            resolve(process.cwd(), 'src/components/android/AndroidPlayerOverlay.tsx'),
            ...playerModuleFiles,
        ].map(filePath => readFileSync(filePath, 'utf8')).join('\n');
        expect(overlaySrc).not.toContain("t('player.aiTheme')");
        expect(overlaySrc).toContain("t('ui.aiTheme')");

        const appearanceSrc = readFileSync(
            resolve(process.cwd(), 'src/components/modal/settings/pages/AppearancePage.tsx'),
            'utf8',
        );
        expect(appearanceSrc).not.toContain("t('player.aiTheme')");
        expect(appearanceSrc).toContain("t('ui.aiTheme')");

        const lookupKey = (dict: Record<string, unknown>, dottedKey: string): unknown => {
            let current: unknown = dict;
            for (const segment of dottedKey.split('.')) {
                if (typeof current !== 'object' || current === null || !(segment in current)) {
                    return undefined;
                }
                current = (current as Record<string, unknown>)[segment];
            }
            return current;
        };

        const matches = Array.from(overlaySrc.matchAll(/\bt\(\s*['"]([a-zA-Z0-9_.]+)['"]/g));
        const keys = Array.from(new Set(matches.map(match => match[1])));
        expect(keys.length).toBeGreaterThan(20);

        for (const key of keys) {
            expect(lookupKey(enLocale as Record<string, unknown>, key), `missing en.ts key: ${key}`).toBeTruthy();
            expect(lookupKey(zhCnLocale as Record<string, unknown>, key), `missing zh-CN.ts key: ${key}`).toBeTruthy();
        }
    });

    it('uses symmetric 3-column centered header with 44px icon back button and omits dead refresh button for local collections', async () => {
        const localCollection: ProviderCollection = {
            id: 'local-album:ambient-works',
            type: 'local_album',
            name: 'Ambient Works',
            providerId: 'local',
            providerData: { localAlbumName: 'Ambient Works' },
            trackCount: 1,
        };

        await act(async () => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection: localCollection,
                    providerId: 'local',
                    localSongs: [],
                    isSplitPane: false,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
            await Promise.resolve();
        });

        const header = container.querySelector<HTMLElement>('[data-testid="android-collection-detail-header"]');
        const backBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-collection-detail-back"]');
        const stickyTitle = container.querySelector<HTMLElement>('[data-testid="android-collection-sticky-title"]');
        const refreshBtn = container.querySelector<HTMLButtonElement>('button[aria-label="android.actions.refresh"]');

        expect(header).not.toBeNull();
        expect(header?.className).toContain('grid');
        expect(header?.className).toContain('grid-cols-[44px_minmax(0,1fr)_44px]');
        expect(backBtn).not.toBeNull();
        expect(backBtn?.className).toContain('is-icon');
        expect(backBtn?.getAttribute('aria-label')).toBe('android.actions.backToLibrary');
        expect(backBtn?.getAttribute('title')).toBe('android.actions.backToLibrary');
        expect(backBtn?.querySelector('span')).toBeNull();
        expect(stickyTitle).not.toBeNull();
        expect(refreshBtn).toBeNull();

        // Online collection retains the refresh button in the right 44px slot.
        vi.spyOn(omni, 'getCollectionTracks').mockResolvedValue({
            items: [makeSong('online-1') as unknown as Awaited<ReturnType<typeof omni.getCollectionTracks>>['items'][number]],
            hasMore: false,
            nextOffset: 1,
        });
        const onlineCollection: ProviderCollection = {
            id: 'online-album-1',
            type: 'album',
            name: 'Online Album',
            providerId: 'netease',
            trackCount: 1,
        };
        await act(async () => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection: onlineCollection,
                    providerId: 'netease',
                    isSplitPane: false,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
            await Promise.resolve();
        });
        const onlineRefreshBtn = container.querySelector<HTMLButtonElement>('button[aria-label="android.actions.refresh"]');
        expect(onlineRefreshBtn).not.toBeNull();
        expect(onlineRefreshBtn?.className).toContain('is-icon');
    });

    it('renders elastic min-w-9 whitespace-nowrap time labels for 100+ minute durations in AndroidScrubber', () => {
        const currentTime = motionValue(6145);
        act(() => {
            root.render(
                React.createElement(AndroidScrubber, {
                    currentTime,
                    safeDuration: 6145,
                    onSeek: vi.fn(),
                    seekLabel: 'Seek',
                }),
            );
        });

        const timeLabels = Array.from(container.querySelectorAll<HTMLSpanElement>('.android-scrubber-time'));
        expect(timeLabels).toHaveLength(2);
        for (const label of timeLabels) {
            expect(label.textContent).toBe('102:25');
            expect(label.className).toContain('min-w-9');
            expect(label.className).toContain('whitespace-nowrap');
            expect(label.className).not.toMatch(/(?:^|\s)w-9(?:\s|$)/);
        }
    });

    it('aligns detail hero to flex-start, toggles is-scrolled on non-split header (list and non-list), and resets measuredHeroHeight on collection switch', async () => {
        const androidCss = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
        expect(androidCss).toMatch(/\.android-detail-hero\s*\{[^}]*align-items:\s*flex-start;[^}]*padding:\s*12px 0 24px;/s);
        expect(androidCss).toContain('.android-detail:not(.is-split) .android-detail-header.is-scrolled');
        expect(androidCss).toContain('box-shadow: inset 0 -1px var(--android-rule);');
        const detailHeaderBlock = androidCss.slice(
            androidCss.indexOf('.android-detail-header {'),
            androidCss.indexOf('.android-detail-hero {'),
        );
        expect(detailHeaderBlock).not.toContain('backdrop-filter');

        const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
        let mockHeroHeight = 284;
        let triggerResizeObserver = true;
        const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.classList.contains('android-detail-hero')) {
                return {
                    top: 0,
                    left: 0,
                    right: 358,
                    bottom: mockHeroHeight,
                    width: 358,
                    height: mockHeroHeight,
                    x: 0,
                    y: 0,
                    toJSON: () => ({}),
                } as DOMRect;
            }
            return origGetBoundingClientRect.call(this);
        });

        class ControlledResizeObserver {
            private cb: ResizeObserverCallback;
            constructor(cb: ResizeObserverCallback) {
                this.cb = cb;
            }
            observe(target: Element) {
                if (!triggerResizeObserver && target.classList.contains('android-detail-hero')) return;
                this.cb(
                    [{
                        target,
                        contentRect: { width: 390, height: 680, top: 0, left: 0, bottom: 680, right: 390, x: 0, y: 0, toJSON: () => ({}) },
                    } as ResizeObserverEntry],
                    this as unknown as ResizeObserver,
                );
            }
            unobserve() {}
            disconnect() {}
        }
        vi.stubGlobal('ResizeObserver', ControlledResizeObserver);

        try {
            const localSongs = Array.from({ length: 4 }, (_, idx) => ({
                id: `ls-${idx}`,
                fileName: `ls-${idx}.flac`,
                filePath: `Music/A/ls-${idx}.flac`,
                folderName: 'Music/A',
                title: `Track ${idx + 1}`,
                titleOrigin: 'import' as const,
                importedMetadata: {
                    title: `Track ${idx + 1}`,
                    titleSource: 'embedded' as const,
                    artistNames: ['Artist A'],
                    albumName: idx < 2 ? 'Long Desc Album' : 'Short Album',
                },
                duration: 200_000,
                fileSize: 1024,
                fileLastModified: 1_700_000_000_000,
                fileSignature: `sig-${idx}`,
                mimeType: 'audio/flac',
                bitrate: 800_000,
                addedAt: 1_700_000_000_000,
                embeddedMetadataVersion: 2,
            }));

            const longCollection: ProviderCollection = {
                id: 'local_album:Long Desc Album',
                type: 'local_album',
                name: 'Long Desc Album',
                description: 'Extended editorial notes spanning multiple lines in the hero area.',
                providerId: 'local',
                providerData: { localAlbumName: 'Long Desc Album' },
                trackCount: 2,
            };

            await act(async () => {
                root.render(
                    React.createElement(AndroidCollectionDetail, {
                        collection: longCollection,
                        providerId: 'local',
                        localSongs,
                        isSplitPane: false,
                        onPlaySong: vi.fn(),
                        onClose: vi.fn(),
                    }),
                );
                await Promise.resolve();
            });

            const header = container.querySelector<HTMLElement>('[data-testid="android-collection-detail-header"]');
            expect(header).not.toBeNull();
            expect(header?.classList.contains('is-scrolled')).toBe(false);

            const heroWrapperBefore = container.querySelector<HTMLElement>('.android-detail-hero')?.parentElement;
            expect(heroWrapperBefore).not.toBeNull();
            expect(parseFloat(heroWrapperBefore!.style.height)).toBe(284);

            // Scroll past sticky threshold -> header attaches is-scrolled class.
            const scrollEl = container.querySelector<HTMLElement>('.android-scroll');
            expect(scrollEl).not.toBeNull();
            act(() => {
                Object.defineProperty(scrollEl, 'scrollTop', { value: 300, configurable: true, writable: true });
                scrollEl?.dispatchEvent(new Event('scroll', { bubbles: true }));
            });
            expect(header?.classList.contains('is-scrolled')).toBe(true);

            // Switch to a short collection when DOM measurement temporarily returns 0:
            // heroHeight must immediately fall back to 212px instead of carrying over 284px.
            mockHeroHeight = 0;
            triggerResizeObserver = false;
            const shortCollection: ProviderCollection = {
                id: 'local_album:Short Album',
                type: 'local_album',
                name: 'Short Album',
                providerId: 'local',
                providerData: { localAlbumName: 'Short Album' },
                trackCount: 2,
            };

            await act(async () => {
                root.render(
                    React.createElement(AndroidCollectionDetail, {
                        collection: shortCollection,
                        providerId: 'local',
                        localSongs,
                        isSplitPane: false,
                        onPlaySong: vi.fn(),
                        onClose: vi.fn(),
                    }),
                );
                await Promise.resolve();
            });

            expect(header?.classList.contains('is-scrolled')).toBe(false);
            const heroWrapperAfter = container.querySelector<HTMLElement>('.android-detail-hero')?.parentElement;
            expect(heroWrapperAfter).not.toBeNull();
            expect(parseFloat(heroWrapperAfter!.style.height)).toBe(212);

            // Non-list scroll container also toggles is-scrolled cleanly.
            await act(async () => {
                root.render(
                    React.createElement(AndroidCollectionDetail, {
                        collection: {
                            id: 'local_album:Empty Album',
                            type: 'local_album',
                            name: 'Empty Album',
                            providerId: 'local',
                            providerData: { localAlbumName: 'Empty Album' },
                            trackCount: 0,
                        },
                        providerId: 'local',
                        localSongs: [],
                        isSplitPane: false,
                        onPlaySong: vi.fn(),
                        onClose: vi.fn(),
                    }),
                );
                await Promise.resolve();
            });

            const nonListScroll = container.querySelector<HTMLElement>('[data-testid="android-collection-nonlist-scroll"]');
            expect(nonListScroll).not.toBeNull();
            expect(header?.classList.contains('is-scrolled')).toBe(false);
            act(() => {
                Object.defineProperty(nonListScroll, 'scrollTop', { value: 260, configurable: true, writable: true });
                nonListScroll?.dispatchEvent(new Event('scroll', { bubbles: true }));
            });
            expect(header?.classList.contains('is-scrolled')).toBe(true);
        } finally {
            rectSpy.mockRestore();
            vi.unstubAllGlobals();
        }
    });

    it('resets scrollTop to 0 for both virtualized list and non-list scroll containers when switching collections in split pane', async () => {
        const localSongs = Array.from({ length: 4 }, (_, idx) => ({
            id: `split-reset-${idx}`,
            fileName: `split-reset-${idx}.flac`,
            filePath: `Music/Split/split-reset-${idx}.flac`,
            folderName: 'Music/Split',
            title: `Split Track ${idx + 1}`,
            titleOrigin: 'import' as const,
            importedMetadata: {
                title: `Split Track ${idx + 1}`,
                titleSource: 'embedded' as const,
                artistNames: ['Split Artist'],
                albumName: idx < 2 ? 'Split Album A' : 'Split Album B',
            },
            duration: 200_000,
            fileSize: 1024,
            fileLastModified: 1_700_000_000_000,
            fileSignature: `split-sig-${idx}`,
            mimeType: 'audio/flac',
            bitrate: 800_000,
            addedAt: 1_700_000_000_000,
            embeddedMetadataVersion: 2,
        }));

        const albumA: ProviderCollection = {
            id: 'local_album:Split Album A',
            type: 'local_album',
            name: 'Split Album A',
            providerId: 'local',
            providerData: { localAlbumName: 'Split Album A' },
            trackCount: 2,
        };
        const albumB: ProviderCollection = {
            id: 'local_album:Split Album B',
            type: 'local_album',
            name: 'Split Album B',
            providerId: 'local',
            providerData: { localAlbumName: 'Split Album B' },
            trackCount: 2,
        };

        await act(async () => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection: albumA,
                    providerId: 'local',
                    localSongs,
                    isSplitPane: true,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
            await Promise.resolve();
        });

        const header = container.querySelector<HTMLElement>('[data-testid="android-collection-detail-header"]');
        const stickyTitle = container.querySelector<HTMLElement>('[data-testid="android-collection-sticky-title"]');
        const listScrollEl = container.querySelector<HTMLElement>('.android-scroll');
        expect(listScrollEl).not.toBeNull();
        expect(listScrollEl?.getAttribute('data-testid')).not.toBe('android-collection-nonlist-scroll');

        act(() => {
            Object.defineProperty(listScrollEl, 'scrollTop', { value: 300, configurable: true, writable: true });
            listScrollEl?.dispatchEvent(new Event('scroll', { bubbles: true }));
        });
        expect(listScrollEl?.scrollTop).toBe(300);
        expect(stickyTitle?.getAttribute('aria-hidden')).toBe('false');
        expect(header?.classList.contains('is-scrolled')).toBe(true);

        // Switching to another list-backed collection in split pane resets list scrollTop to 0 and hides sticky header.
        await act(async () => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection: albumB,
                    providerId: 'local',
                    localSongs,
                    isSplitPane: true,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
            await Promise.resolve();
        });

        const listScrollElAfter = container.querySelector<HTMLElement>('.android-scroll');
        expect(listScrollElAfter).toBe(listScrollEl);
        expect(listScrollElAfter?.scrollTop).toBe(0);
        expect(stickyTitle?.getAttribute('aria-hidden')).toBe('true');
        expect(header?.classList.contains('is-scrolled')).toBe(false);

        // Non-list scroll container also resets scrollTop to 0 when switching between non-list collections in split pane.
        const emptyA: ProviderCollection = {
            id: 'local_album:Empty Split A',
            type: 'local_album',
            name: 'Empty Split A',
            providerId: 'local',
            providerData: { localAlbumName: 'Empty Split A' },
            trackCount: 0,
        };
        const emptyB: ProviderCollection = {
            id: 'local_album:Empty Split B',
            type: 'local_album',
            name: 'Empty Split B',
            providerId: 'local',
            providerData: { localAlbumName: 'Empty Split B' },
            trackCount: 0,
        };

        await act(async () => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection: emptyA,
                    providerId: 'local',
                    localSongs: [],
                    isSplitPane: true,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
            await Promise.resolve();
        });

        const nonListScrollEl = container.querySelector<HTMLElement>('[data-testid="android-collection-nonlist-scroll"]');
        expect(nonListScrollEl).not.toBeNull();
        act(() => {
            Object.defineProperty(nonListScrollEl, 'scrollTop', { value: 260, configurable: true, writable: true });
            nonListScrollEl?.dispatchEvent(new Event('scroll', { bubbles: true }));
        });
        expect(nonListScrollEl?.scrollTop).toBe(260);
        expect(stickyTitle?.getAttribute('aria-hidden')).toBe('false');
        expect(header?.classList.contains('is-scrolled')).toBe(true);

        await act(async () => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection: emptyB,
                    providerId: 'local',
                    localSongs: [],
                    isSplitPane: true,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
            await Promise.resolve();
        });

        const nonListScrollElAfter = container.querySelector<HTMLElement>('[data-testid="android-collection-nonlist-scroll"]');
        expect(nonListScrollElAfter).toBe(nonListScrollEl);
        expect(nonListScrollElAfter?.scrollTop).toBe(0);
        expect(stickyTitle?.getAttribute('aria-hidden')).toBe('true');
        expect(header?.classList.contains('is-scrolled')).toBe(false);
    });
});
