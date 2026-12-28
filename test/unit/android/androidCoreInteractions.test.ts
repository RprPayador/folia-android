// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AndroidPlayerOverlay } from '../../../src/components/android/AndroidPlayerOverlay';
import { AndroidStreamingSectionList } from '../../../src/components/android/AndroidStreamingSectionList';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';
import * as bandcampFeedModule from '../../../src/components/android/useBandcampMusicFeed';
import type { StreamingSectionBlock } from '../../../src/components/android/useAndroidStreamingFeeds';
import { useThemeSettingsStore } from '../../../src/stores/useThemeSettingsStore';
import { PlayerState, type UnifiedSong } from '../../../src/types';
import type { ProviderCollection } from '../../../src/types/onlineMusic';

// Verifies real JSDOM user interactions in AndroidPlayerOverlay and AndroidStreamingSectionList.

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal();
    return {
        ...(actual as Record<string, unknown>),
        useTranslation: () => ({ t: (key: string) => key }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const makeSong = (id: string, name = `Song ${id}`): UnifiedSong => ({
    id,
    name,
    artists: [{ id: `artist-${id}`, name: 'Artist A' }],
    album: { id: `album-${id}`, name: 'Album A' },
    durationMs: 205_000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
} as unknown as UnifiedSong);

const makeCollection = (id: string, providerId: 'bandcamp' | 'netease' | 'soundcloud' = 'bandcamp'): ProviderCollection => ({
    id,
    providerId,
    type: 'album',
    name: `Collection ${id}`,
    trackCount: 8,
    artists: [{ id: `a-${id}`, name: 'Artist A' }],
});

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
                        height: 640,
                        top: 0,
                        left: 0,
                        bottom: 640,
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

describe('AndroidPlayerOverlay interactions', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true, writable: true });
        Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true, writable: true });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        useThemeSettingsStore.setState({ isDaylight: false });
        useAndroidUiStore.setState({
            stageStyle: 'fullscreen',
            isQueueSheetOpen: false,
            isStylePickerOpen: false,
            isQualityPickerOpen: false,
            keepScreenOn: false,
        });
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        useAndroidUiStore.setState({
            stageStyle: 'fullscreen',
            isQueueSheetOpen: false,
            isStylePickerOpen: false,
            isQualityPickerOpen: false,
            keepScreenOn: false,
        });
        vi.restoreAllMocks();
    });

    it('dispatches transport, loop, back, and local-like callbacks when buttons are clicked', async () => {
        const songA = makeSong('t-1', 'First Track');
        const songB = makeSong('t-2', 'Second Track');
        const callbacks = {
            onBack: vi.fn(),
            onTogglePlay: vi.fn(),
            onPrevTrack: vi.fn(),
            onNextTrack: vi.fn(),
            onSeek: vi.fn(),
            onToggleLoop: vi.fn(),
            onToggleLike: vi.fn(),
            onToggleLocalLike: vi.fn(),
            onVisualizerModeChange: vi.fn(),
            onAudioQualityChange: vi.fn(),
            onPlaySong: vi.fn(),
        };

        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, {
                currentSong: songA,
                coverUrl: null,
                playerState: PlayerState.PAUSED,
                currentTime: motionValue(15),
                duration: 205,
                loopMode: 'off',
                isLiked: false,
                isLocalLiked: false,
                visualizerMode: 'classic',
                audioQuality: 'standard',
                playQueue: [songA, songB],
                ...callbacks,
            }));
        });

        const backBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-player-back"]');
        const playBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-player-toggle-play"]');
        const prevBtn = container.querySelector<HTMLButtonElement>('button[aria-label="android.actions.previous"]');
        const nextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="android.actions.next"]');
        const loopBtn = container.querySelector<HTMLButtonElement>('button[aria-pressed][aria-label^="player."]');
        const localLikeBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-local-like-btn"]');

        await act(async () => {
            backBtn?.click();
            playBtn?.click();
            prevBtn?.click();
            nextBtn?.click();
            loopBtn?.click();
            localLikeBtn?.click();
        });

        expect(callbacks.onBack).toHaveBeenCalledTimes(1);
        expect(callbacks.onTogglePlay).toHaveBeenCalledTimes(1);
        expect(callbacks.onPrevTrack).toHaveBeenCalledTimes(1);
        expect(callbacks.onNextTrack).toHaveBeenCalledTimes(1);
        expect(callbacks.onToggleLoop).toHaveBeenCalledTimes(1);
        expect(callbacks.onToggleLocalLike).toHaveBeenCalledTimes(1);
    });

    it('opens and interacts with style, quality, and queue sheets via button clicks', async () => {
        const songA = makeSong('q-1', 'Alpha');
        const songB = makeSong('q-2', 'Beta');
        const onPlaySong = vi.fn();
        const onAudioQualityChange = vi.fn();
        const onGenerateTheme = vi.fn();
        const onOpenThemePark = vi.fn();
        const onOpenAiSettings = vi.fn();
        const onSelectThemeMode = vi.fn();

        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, {
                currentSong: songA,
                coverUrl: null,
                playerState: PlayerState.PAUSED,
                currentTime: motionValue(0),
                duration: 205,
                loopMode: 'all',
                isLiked: false,
                visualizerMode: 'classic',
                audioQuality: 'standard',
                playQueue: [songA, songB],
                onBack: vi.fn(),
                onTogglePlay: vi.fn(),
                onPrevTrack: vi.fn(),
                onNextTrack: vi.fn(),
                onSeek: vi.fn(),
                onToggleLoop: vi.fn(),
                onToggleLike: vi.fn(),
                onVisualizerModeChange: vi.fn(),
                onAudioQualityChange,
                onPlaySong,
                onSelectThemeMode,
                onGenerateTheme,
                onOpenThemePark,
                onOpenAiSettings,
            }));
        });

        // 1) Open style picker sheet and trigger generate theme + theme park (which closes the sheet).
        const styleBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-lyric-style-btn"]');
        await act(async () => {
            styleBtn?.click();
        });
        expect(container.querySelector('[data-testid="android-lyric-style-sheet"]')).not.toBeNull();

        const genBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-player-generate-theme-btn"]');
        await act(async () => {
            genBtn?.click();
        });
        expect(onGenerateTheme).toHaveBeenCalledTimes(1);

        const parkBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-player-theme-park-btn"]');
        await act(async () => {
            parkBtn?.click();
        });
        expect(onOpenThemePark).toHaveBeenCalledTimes(1);
        expect(useAndroidUiStore.getState().isStylePickerOpen).toBe(false);

        // 2) Open quality sheet and select a quality option if available, then close via close button.
        const qualityBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-quality-btn"]');
        await act(async () => {
            qualityBtn?.click();
        });
        const qualitySheet = container.querySelector('[data-testid="android-quality-sheet"]');
        expect(qualitySheet).not.toBeNull();

        const firstOption = qualitySheet?.querySelector<HTMLButtonElement>('[data-testid^="android-quality-option-"]');
        if (firstOption) {
            await act(async () => {
                firstOption.click();
            });
            expect(onAudioQualityChange).toHaveBeenCalledTimes(1);
            expect(useAndroidUiStore.getState().isQualityPickerOpen).toBe(false);
        } else {
            const closeBtn = qualitySheet?.querySelector<HTMLButtonElement>('button[aria-label="android.actions.close"]');
            await act(async () => {
                closeBtn?.click();
            });
            expect(useAndroidUiStore.getState().isQualityPickerOpen).toBe(false);
        }

        // 3) Open queue drawer and click the second track row to play it and dismiss the drawer.
        const queueBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-queue-btn"]');
        await act(async () => {
            queueBtn?.click();
        });
        const queueSheet = container.querySelector('[data-testid="android-queue-sheet"]');
        expect(queueSheet).not.toBeNull();

        const rows = queueSheet?.querySelectorAll<HTMLButtonElement>('[data-testid="android-queue-row"]') ?? [];
        expect(rows.length).toBeGreaterThanOrEqual(2);
        await act(async () => {
            rows[1]?.click();
        });
        expect(onPlaySong).toHaveBeenCalledWith(songB, [songA, songB]);
        expect(useAndroidUiStore.getState().isQueueSheetOpen).toBe(false);
    });
});

describe('AndroidStreamingSectionList interactions', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        Object.defineProperty(container, 'clientWidth', { value: 400, configurable: true });
        Object.defineProperty(container, 'clientHeight', { value: 640, configurable: true });
        document.body.appendChild(container);
        root = createRoot(container);
        vi.stubGlobal('ResizeObserver', MockResizeObserver);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    const makeCardSection = (
        id: string,
        providerId: 'bandcamp' | 'netease' | 'soundcloud',
        title: string,
        overrides: Partial<StreamingSectionBlock> = {},
    ): StreamingSectionBlock => ({
        id,
        providerId,
        providerLabel: providerId === 'bandcamp' ? 'Bandcamp' : providerId === 'netease' ? 'NetEase' : 'SoundCloud',
        providerMark: { color: '#1da0c3', letter: providerId[0].toUpperCase() },
        title,
        items: [
            {
                collection: makeCollection(`${id}-1`, providerId),
                providerId,
                providerLabel: providerId === 'bandcamp' ? 'Bandcamp' : providerId === 'netease' ? 'NetEase' : 'SoundCloud',
                providerMark: { color: '#1da0c3', letter: providerId[0].toUpperCase() },
                subtitle: 'Artist A',
                groupTag: 'album',
            },
        ],
        totalCount: 12,
        isLoading: false,
        error: false,
        signedIn: true,
        needsSignIn: false,
        ...overrides,
    });

    const baseListProps = () => ({
        columns: 2,
        layoutMode: 'accordion' as const,
        expandedCarouselSectionId: null as string | null,
        onExpandedCarouselSectionChange: vi.fn(),
        hasMiniPlayer: false,
        useLeftRail: false,
        showSourceBadges: true,
        selectedCollection: null,
        onPlaySong: vi.fn(),
        onSelectCollection: vi.fn(),
        onTriggerWebLogin: vi.fn(),
        onTriggerQrLogin: vi.fn(),
        onTriggerCookieLogin: vi.fn(),
        onRefresh: vi.fn(),
        onRefreshProvider: vi.fn(),
        onLoadMoreExplore: vi.fn(),
        onLoadMoreAlbums: vi.fn(),
    });

    it('switches expanded provider bars, collapses all, and toggles Bandcamp music subsections in accordion mode', async () => {
        const bcFeed = makeCardSection('rec:bandcamp:bandcamp-music-feed', 'bandcamp', 'Music Feed');
        const neteaseSection = makeCardSection('netease-playlists', 'netease', 'Playlists');
        const props = baseListProps();

        await act(async () => {
            root.render(React.createElement(AndroidStreamingSectionList, {
                ...props,
                sections: [bcFeed, neteaseSection],
            }));
        });

        const bcHeader = container.querySelector<HTMLButtonElement>('[data-testid="android-accordion-header-bandcamp"]');
        const neHeader = container.querySelector<HTMLButtonElement>('[data-testid="android-accordion-header-netease"]');
        expect(bcHeader?.getAttribute('data-expanded')).toBe('true');
        expect(neHeader?.getAttribute('data-expanded')).toBe('false');

        // Toggle collapsible Bandcamp Music Feed subsection closed then open.
        const subToggle = container.querySelector<HTMLButtonElement>(
            '[data-testid="android-subsection-toggle-rec:bandcamp:bandcamp-music-feed"]',
        );
        expect(subToggle?.getAttribute('aria-expanded')).toBe('true');
        await act(async () => {
            subToggle?.click();
        });
        expect(subToggle?.getAttribute('aria-expanded')).toBe('false');
        await act(async () => {
            subToggle?.click();
        });
        expect(subToggle?.getAttribute('aria-expanded')).toBe('true');

        // Click NetEase header -> switches expansion to NetEase.
        await act(async () => {
            neHeader?.click();
        });
        expect(bcHeader?.getAttribute('data-expanded')).toBe('false');
        expect(neHeader?.getAttribute('data-expanded')).toBe('true');

        // Click NetEase header again -> collapses all and shows hint.
        await act(async () => {
            neHeader?.click();
        });
        expect(neHeader?.getAttribute('data-expanded')).toBe('false');
        expect(container.querySelector('[data-testid="android-accordion-body"]')).toBeNull();
        expect(container.textContent).toContain('android.streaming.accordionCollapsedHint');
    });

    it('supports carousel preview drill-down via All N button and returning via Back button', async () => {
        const secA = makeCardSection('bandcamp-albums', 'bandcamp', 'Collection');
        const secB = makeCardSection('netease-playlists', 'netease', 'Playlists');
        const props = {
            ...baseListProps(),
            layoutMode: 'carousel' as const,
        };

        await act(async () => {
            root.render(React.createElement(AndroidStreamingSectionList, {
                ...props,
                sections: [secA, secB],
            }));
        });

        expect(container.querySelector('[data-layout-mode="carousel"]')).not.toBeNull();
        // Carousel overview shows count in the right-side "All N" button and omits duplicate left count.
        const secAHead = container.querySelector('[data-section-id="bandcamp-albums"] .android-section-head');
        expect(secAHead?.querySelector('[data-testid="android-section-count"]')).toBeNull();
        const allBtn = container.querySelector<HTMLButtonElement>(
            '[data-testid="android-carousel-all-btn"][data-section-id="bandcamp-albums"]',
        );
        expect(allBtn).not.toBeNull();

        await act(async () => {
            allBtn?.click();
        });
        expect(props.onExpandedCarouselSectionChange).toHaveBeenCalledWith('bandcamp-albums');

        // Re-render in expanded sub-view and verify expanded header keeps android-section-count.
        await act(async () => {
            root.render(React.createElement(AndroidStreamingSectionList, {
                ...props,
                expandedCarouselSectionId: 'bandcamp-albums',
                sections: [secA, secB],
            }));
        });

        expect(container.querySelector('[data-layout-mode="carousel-expanded"]')).not.toBeNull();
        const expandedHeader = container.querySelector('[data-testid="android-carousel-expanded-header"]');
        expect(expandedHeader?.querySelector('[data-testid="android-section-count"]')?.textContent).toBe('12');
        const backBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-carousel-back-btn"]');
        await act(async () => {
            backBtn?.click();
        });
        expect(props.onExpandedCarouselSectionChange).toHaveBeenLastCalledWith(null);
    });

    it('deduplicates single-provider card eyebrow prefixes across single, carousel, carousel-expanded, and accordion layouts while preserving mixed-source prefixes', async () => {
        const neteaseSection = makeCardSection('netease-playlists', 'netease', 'Playlists', {
            items: [
                {
                    collection: { ...makeCollection('ne-1', 'netease'), type: 'playlist' },
                    providerId: 'netease',
                    providerLabel: 'NetEase',
                    providerMark: { color: '#e60026', letter: 'N' },
                    subtitle: 'Creator',
                    groupTag: 'playlist',
                },
            ],
        });
        const bandcampSection = makeCardSection('bandcamp-albums', 'bandcamp', 'Collection');
        const mixedSection = makeCardSection('mixed-playlists', 'netease', 'Playlists', {
            items: [
                {
                    collection: { ...makeCollection('mix-ne', 'netease'), type: 'playlist' },
                    providerId: 'netease',
                    providerLabel: 'NetEase',
                    providerMark: { color: '#e60026', letter: 'N' },
                    subtitle: 'Creator',
                    groupTag: 'playlist',
                },
                {
                    collection: makeCollection('mix-bc', 'bandcamp'),
                    providerId: 'bandcamp',
                    providerLabel: 'Bandcamp',
                    providerMark: { color: '#1da0c3', letter: 'B' },
                    subtitle: 'Artist',
                    groupTag: 'album',
                },
            ],
        });

        const props = baseListProps();

        // 1) Single mode: keeps left android-section-count and omits repeated provider prefix on single-provider cards.
        await act(async () => {
            root.render(React.createElement(AndroidStreamingSectionList, {
                ...props,
                sections: [neteaseSection],
            }));
        });
        expect(container.querySelector('[data-layout-mode="single"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="android-section-count"]')?.textContent).toBe('12');
        expect(container.querySelector('[data-testid="android-card-source-badge"]')?.textContent).toBe('android.badges.playlist');

        // 2) Carousel overview: omits repeated provider prefix on single-provider cards.
        await act(async () => {
            root.render(React.createElement(AndroidStreamingSectionList, {
                ...props,
                layoutMode: 'carousel',
                sections: [neteaseSection, bandcampSection],
            }));
        });
        const carouselBadges = Array.from(container.querySelectorAll('[data-testid="android-card-source-badge"]')).map(el => el.textContent);
        expect(carouselBadges).toEqual(['android.badges.playlist', 'android.badges.album']);

        // 3) Carousel expanded: omits repeated provider prefix on single-provider cards.
        await act(async () => {
            root.render(React.createElement(AndroidStreamingSectionList, {
                ...props,
                layoutMode: 'carousel',
                expandedCarouselSectionId: neteaseSection.id,
                sections: [neteaseSection, bandcampSection],
            }));
        });
        expect(container.querySelector('[data-testid="android-card-source-badge"]')?.textContent).toBe('android.badges.playlist');

        // 4) Accordion mode: omits repeated provider prefix on single-provider cards.
        await act(async () => {
            root.render(React.createElement(AndroidStreamingSectionList, {
                ...props,
                layoutMode: 'accordion',
                sections: [neteaseSection, bandcampSection],
            }));
        });
        expect(container.querySelector('[data-testid="android-card-source-badge"]')?.textContent).toBe('android.badges.playlist');

        // 5) Cross-provider mixed section with showSourceBadges=true retains provider prefix.
        await act(async () => {
            root.render(React.createElement(AndroidStreamingSectionList, {
                ...props,
                layoutMode: 'carousel',
                sections: [mixedSection, bandcampSection],
            }));
        });
        const mixedRow = container.querySelector(`[data-testid="android-carousel-row-${mixedSection.id}"]`);
        const mixedBadges = Array.from(mixedRow?.querySelectorAll('[data-testid="android-card-source-badge"]') ?? []).map(el => el.textContent);
        expect(mixedBadges).toEqual(['NetEase · android.badges.playlist', 'Bandcamp · android.badges.album']);
    });

    it('recovers from section errors via retry, dispatches pagination load-more, card select, and feed track playback', async () => {
        const retryFeedSpy = vi.spyOn(bandcampFeedModule, 'retryMusicFeed').mockResolvedValue(undefined);
        const props = baseListProps();

        // 1) Error state in single mode triggers onRefresh on retry click.
        const errorSection = makeCardSection('netease-error', 'netease', 'Playlists', {
            items: [],
            error: true,
        });
        await act(async () => {
            root.render(React.createElement(AndroidStreamingSectionList, {
                ...props,
                sections: [errorSection],
            }));
        });
        const retryBtn = container.querySelector<HTMLButtonElement>('[role="alert"] button');
        expect(retryBtn).not.toBeNull();
        await act(async () => {
            retryBtn?.click();
        });
        expect(props.onRefresh).toHaveBeenCalledTimes(1);

        // 2) Bandcamp Music Feed error triggers retryMusicFeed.
        const bcErrorSection = makeCardSection('rec:bandcamp:bandcamp-music-feed', 'bandcamp', 'Music Feed', {
            items: [],
            error: true,
        });
        await act(async () => {
            root.render(React.createElement(AndroidStreamingSectionList, {
                ...props,
                sections: [bcErrorSection],
            }));
        });
        const bcRetryBtn = container.querySelector<HTMLButtonElement>('[role="alert"] button');
        await act(async () => {
            bcRetryBtn?.click();
            await Promise.resolve();
        });
        expect(retryFeedSpy).toHaveBeenCalledTimes(1);

        // 3) Card selection & explore pagination load-more.
        const pagedSection = makeCardSection('sc-explore', 'soundcloud', 'Explore', {
            moreCursor: 'cursor-2',
            hasMore: true,
        });
        await act(async () => {
            root.render(React.createElement(AndroidStreamingSectionList, {
                ...props,
                sections: [pagedSection],
            }));
        });
        const card = container.querySelector<HTMLButtonElement>('[data-testid="android-collection-card"]');
        await act(async () => {
            card?.click();
        });
        expect(props.onSelectCollection).toHaveBeenCalledWith(pagedSection.items[0].collection);

        const loadMoreBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-load-more-btn"]');
        await act(async () => {
            loadMoreBtn?.click();
        });
        expect(props.onLoadMoreExplore).toHaveBeenCalledWith('soundcloud', 'sc-explore', 'cursor-2');

        // 4) Feed track row playback passes clicked song and section queue.
        const song1 = makeSong('feed-1', 'Feed Song 1');
        const song2 = makeSong('feed-2', 'Feed Song 2');
        const songSection = makeCardSection('soundcloud-feed', 'soundcloud', 'Feed', {
            items: [],
            songs: [
                { song: song1, subtitle: 'Artist A posted' },
                { song: song2, subtitle: 'Artist B posted' },
            ],
            totalCount: 2,
        });
        await act(async () => {
            root.render(React.createElement(AndroidStreamingSectionList, {
                ...props,
                sections: [songSection],
            }));
        });
        const trackRows = container.querySelectorAll<HTMLButtonElement>('[data-testid="android-feed-track-row"]');
        expect(trackRows.length).toBe(2);
        await act(async () => {
            trackRows[1]?.click();
        });
        expect(props.onPlaySong).toHaveBeenCalledWith(song2, [song1, song2]);
    });
});
