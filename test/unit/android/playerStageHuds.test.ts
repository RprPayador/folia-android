// @vitest-environment jsdom
import React, { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FullscreenLyricsHud } from '../../../src/components/android/player/FullscreenLyricsHud';
import type {
    PlayerActionBarState,
    PlayerLikeControlState,
    PlayerTransportControlState,
} from '../../../src/components/android/player/PlayerControlPrimitives';
import { SplitStageLeftPanel } from '../../../src/components/android/player/SplitStageLeftPanel';
import { TabletopStageHud } from '../../../src/components/android/player/TabletopStageHud';

// Verifies behavioral contracts for TabletopStageHud, SplitStageLeftPanel, and FullscreenLyricsHud.

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal();
    return {
        ...(actual as Record<string, unknown>),
        useTranslation: () => ({ t: (key: string) => key }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const makeLikeState = (overrides: Partial<PlayerLikeControlState> = {}): PlayerLikeControlState => ({
    cloudDisabled: false,
    cloudDisabledReason: null,
    cloudLiked: false,
    cloudLikeLabel: 'Cloud Like',
    cloudDisabledHint: '',
    cloudShortStatus: '',
    localDisabled: false,
    localLiked: false,
    localLikeLabel: 'Local Like',
    replaceCloudWithPlaylistAction: false,
    canAddCurrentToPlaylist: true,
    addToPlaylistLabel: 'Add to playlist',
    onCloudLikeClick: vi.fn(),
    onLocalLikeClick: vi.fn(),
    onAddCurrentToPlaylist: vi.fn(),
    ...overrides,
});

const makeTransportState = (overrides: Partial<PlayerTransportControlState> = {}): PlayerTransportControlState => ({
    loopMode: 'off',
    isPlaying: false,
    isQueueSheetOpen: false,
    onToggleLoop: vi.fn(),
    onPrevTrack: vi.fn(),
    onTogglePlay: vi.fn(),
    onNextTrack: vi.fn(),
    onOpenQueue: vi.fn(),
    ...overrides,
});

const makeActionBarState = (overrides: Partial<PlayerActionBarState> = {}): PlayerActionBarState => ({
    onOpenLattice: vi.fn(),
    canSplitLandscape: true,
    isSplitLandscape: false,
    onToggleStageStyle: vi.fn(),
    isStylePickerOpen: false,
    onOpenStylePicker: vi.fn(),
    isQualityPickerOpen: false,
    onOpenQualityPicker: vi.fn(),
    keepScreenOn: false,
    onToggleKeepScreenOn: vi.fn(),
    ...overrides,
});

describe('Android player stage HUD behavioral tests', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        await act(async () => {
            root.unmount();
        });
        container.remove();
    });

    describe('TabletopStageHud', () => {
        it('anchors lower control deck to --android-fold-bottom and adapts padding/density for tablet and compact bottom', async () => {
            const onBack = vi.fn();
            const onOpenSettings = vi.fn();
            const currentTime = motionValue(42);

            await act(async () => {
                root.render(
                    React.createElement(TabletopStageHud, {
                        isDaylight: true,
                        isTablet: true,
                        isCompactBottom: true,
                        headerArtwork: '',
                        currentSongName: '',
                        artistLabel: 'Studio Ensemble',
                        currentTime,
                        safeDuration: 180,
                        onSeek: vi.fn(),
                        onBack,
                        onOpenSettings,
                        likeState: makeLikeState(),
                        transport: makeTransportState(),
                        actions: makeActionBarState(),
                    }),
                );
            });

            const header = container.querySelector('[data-testid="android-tabletop-header"]') as HTMLElement;
            const footer = container.querySelector('[data-testid="android-tabletop-controls"]') as HTMLElement;
            expect(header.className).toContain('is-daylight');
            expect(footer.className).toContain('android-player-controls-surface');
            expect(footer.className).toContain('android-hud-scrim-bottom');
            expect(footer.className).toContain('justify-start');
            expect(footer.className).not.toContain('justify-center');
            expect(footer.firstElementChild?.className).toContain('my-auto');
            expect(footer.style.top).toBe('var(--android-player-fold-bottom, var(--android-fold-bottom, 50%))');
            expect(footer.style.paddingTop).toBe('10px');
            expect(footer.style.paddingLeft).toContain('28px');
            // Empty artwork falls back to Disc3 SVG placeholder; empty title falls back to 'Folia'.
            expect(footer.querySelector('img')).toBeNull();
            expect(footer.querySelector('h2')?.textContent).toBe('Folia');

            const backBtn = header.querySelector('[data-testid="android-player-back"]') as HTMLButtonElement;
            const settingsBtn = header.querySelector('button[aria-label="android.actions.settings"]') as HTMLButtonElement;
            await act(async () => {
                backBtn.click();
                settingsBtn.click();
            });
            expect(onBack).toHaveBeenCalledTimes(1);
            expect(onOpenSettings).toHaveBeenCalledTimes(1);
        });

        it('omits settings button when onOpenSettings is undefined and renders cover artwork when provided', async () => {
            await act(async () => {
                root.render(
                    React.createElement(TabletopStageHud, {
                        isDaylight: false,
                        isTablet: false,
                        isCompactBottom: false,
                        headerArtwork: 'https://example.com/cover.jpg',
                        currentSongName: 'Starlight',
                        artistLabel: 'Composer',
                        currentTime: motionValue(0),
                        safeDuration: 200,
                        onSeek: vi.fn(),
                        onBack: vi.fn(),
                        likeState: makeLikeState(),
                        transport: makeTransportState(),
                        actions: makeActionBarState(),
                    }),
                );
            });

            const header = container.querySelector('[data-testid="android-tabletop-header"]') as HTMLElement;
            const footer = container.querySelector('[data-testid="android-tabletop-controls"]') as HTMLElement;
            expect(header.querySelector('button[aria-label="android.actions.settings"]')).toBeNull();
            expect(footer.style.paddingTop).toBe('16px');
            expect(footer.style.paddingLeft).toContain('16px');
            expect(footer.querySelector('img')?.getAttribute('src')).toBe('https://example.com/cover.jpg');
            expect(footer.querySelector('h2')?.textContent).toBe('Starlight');
        });
    });

    describe('SplitStageLeftPanel', () => {
        it('sets book-posture fold CSS variable and isolates all 4 control containers on splitIdleHidden while keeping metadata readable', async () => {
            const topBarRef = createRef<HTMLDivElement>();
            const likeRowRef = createRef<HTMLDivElement>();
            const transportRef = createRef<HTMLDivElement>();
            const actionBarRef = createRef<HTMLDivElement>();

            await act(async () => {
                root.render(
                    React.createElement(SplitStageLeftPanel, {
                        isSplitLandscape: true,
                        isBookAligned: true,
                        isCompactSplitHeight: true,
                        splitIdleHidden: true,
                        isDaylight: false,
                        largeArtwork: 'https://example.com/large.jpg',
                        currentSongName: 'Book Fold Aria',
                        artistLabel: 'Soloist',
                        albumLabel: 'Chamber Works',
                        currentTime: motionValue(15),
                        safeDuration: 210,
                        onSeek: vi.fn(),
                        onBack: vi.fn(),
                        onOpenSettings: vi.fn(),
                        likeState: makeLikeState(),
                        transport: makeTransportState(),
                        actions: makeActionBarState({ isSplitLandscape: true }),
                        splitTopBarRef: topBarRef,
                        splitLikeRowRef: likeRowRef,
                        splitTransportRef: transportRef,
                        splitActionBarRef: actionBarRef,
                    }),
                );
            });

            const panel = container.querySelector('[data-testid="android-split-stage-left"]') as HTMLElement;
            expect(panel.getAttribute('data-fold-aligned')).toBe('book');
            expect(panel.getAttribute('data-compact-split')).toBe('true');
            expect(panel.getAttribute('data-split-idle')).toBe('true');
            expect(panel.className).toContain('android-player-controls-surface');
            expect(panel.style.getPropertyValue('--folia-split-stage-left-width')).toBe('var(--android-player-fold-left, var(--android-fold-left))');
            expect(panel.className).toContain('is-on');
            expect(panel.getAttribute('aria-hidden')).toBeNull();
            expect(topBarRef.current?.className).toContain('z-20');
            const scrollBody = panel.querySelector('.android-scroll.overflow-y-auto.justify-start');
            expect(scrollBody).not.toBeNull();
            expect(scrollBody?.firstElementChild?.className).toContain('my-auto');

            // All 4 control containers are ref-forwarded, marked idle-hidden, inert, and aria-hidden.
            const idleContainers = [topBarRef.current, likeRowRef.current, transportRef.current, actionBarRef.current];
            for (const el of idleContainers) {
                expect(el).not.toBeNull();
                expect(el?.getAttribute('data-idle-hidden')).toBe('true');
                expect(el?.getAttribute('aria-hidden')).toBe('true');
                expect(el?.hasAttribute('inert')).toBe(true);
            }

            // Cover and track metadata stay visible and outside idle-hidden containers.
            const title = panel.querySelector('h2') as HTMLElement;
            expect(title.textContent).toBe('Book Fold Aria');
            expect(title.closest('[data-idle-hidden="true"]')).toBeNull();
            expect(panel.querySelector('p')?.textContent).toBe('Soloist · Chamber Works');
        });

        it('marks panel inert/aria-hidden and strips active surface testids when isSplitLandscape is false', async () => {
            await act(async () => {
                root.render(
                    React.createElement(SplitStageLeftPanel, {
                        isSplitLandscape: false,
                        isBookAligned: false,
                        isCompactSplitHeight: false,
                        splitIdleHidden: false,
                        isDaylight: true,
                        largeArtwork: '',
                        currentSongName: 'Hidden Split',
                        artistLabel: 'Artist',
                        albumLabel: '',
                        currentTime: motionValue(0),
                        safeDuration: 100,
                        onSeek: vi.fn(),
                        onBack: vi.fn(),
                        likeState: makeLikeState(),
                        transport: makeTransportState(),
                        actions: makeActionBarState(),
                        splitTopBarRef: createRef<HTMLDivElement>(),
                        splitLikeRowRef: createRef<HTMLDivElement>(),
                        splitTransportRef: createRef<HTMLDivElement>(),
                        splitActionBarRef: createRef<HTMLDivElement>(),
                    }),
                );
            });

            const panel = container.querySelector('[data-testid="android-split-stage-left"]') as HTMLElement;
            expect(panel.hasAttribute('inert')).toBe(true);
            expect(panel.getAttribute('aria-hidden')).toBe('true');
            expect(panel.getAttribute('data-fold-aligned')).toBeNull();
            expect(panel.querySelector('[data-testid="android-player-back"]')).toBeNull();
            expect(panel.querySelector('[data-testid="android-player-toggle-play"]')).toBeNull();
        });
    });

    describe('FullscreenLyricsHud', () => {
        it('isolates header and footer during exit window (isFullscreenHudExiting) and forwards refs', async () => {
            const headerRef = createRef<HTMLElement>();
            const backRef = createRef<HTMLButtonElement>();
            const settingsRef = createRef<HTMLButtonElement>();
            const footerRef = createRef<HTMLElement>();

            await act(async () => {
                root.render(
                    React.createElement(FullscreenLyricsHud, {
                        isDaylight: false,
                        isTablet: false,
                        isPhoneLandscape: false,
                        hudVisible: true,
                        isFullscreenHudExiting: true,
                        isFullscreenHudInteractive: false,
                        headerArtwork: 'https://example.com/art.jpg',
                        currentSongName: 'Night Sky',
                        artistLabel: 'Composer',
                        currentTime: motionValue(10),
                        safeDuration: 180,
                        onSeek: vi.fn(),
                        onBack: vi.fn(),
                        onOpenSettings: vi.fn(),
                        likeState: makeLikeState(),
                        transport: makeTransportState(),
                        actions: makeActionBarState(),
                        fullscreenHeaderRef: headerRef,
                        fullscreenBackRef: backRef,
                        fullscreenSettingsRef: settingsRef,
                        fullscreenFooterRef: footerRef,
                    }),
                );
            });

            const header = container.querySelector('[data-testid="android-player-header"]') as HTMLElement;
            const footer = container.querySelector('[data-testid="android-player-footer"]') as HTMLElement;
            expect(header.className).toContain('android-player-controls-surface');
            expect(footer.className).toContain('android-player-controls-surface');
            expect(footer.className).toContain('android-hud-scrim-bottom');
            expect(header.getAttribute('data-hud-exiting')).toBe('true');
            expect(header.hasAttribute('inert')).toBe(true);
            expect(header.getAttribute('aria-hidden')).toBe('true');
            expect(footer.getAttribute('data-hud-exiting')).toBe('true');
            expect(footer.hasAttribute('inert')).toBe(true);
            expect(footer.className).toContain('pointer-events-none');
            expect(headerRef.current).toBe(header);
            expect(backRef.current).not.toBeNull();
            expect(backRef.current?.getAttribute('data-testid')).toBeNull();
            expect(settingsRef.current).not.toBeNull();
            expect(footerRef.current).toBe(footer);
        });

        it('toggles hudVisible inert state and adapts footer layout across tablet, phone-landscape, and phone-portrait', async () => {
            const baseProps = {
                isDaylight: false,
                hudVisible: false,
                isFullscreenHudExiting: false,
                isFullscreenHudInteractive: true,
                headerArtwork: '',
                currentSongName: 'Horizon',
                artistLabel: 'Orchestra',
                currentTime: motionValue(5),
                safeDuration: 150,
                onSeek: vi.fn(),
                onBack: vi.fn(),
                onOpenSettings: vi.fn(),
                likeState: makeLikeState(),
                transport: makeTransportState(),
                actions: makeActionBarState(),
                fullscreenHeaderRef: createRef<HTMLElement>(),
                fullscreenBackRef: createRef<HTMLButtonElement>(),
                fullscreenSettingsRef: createRef<HTMLButtonElement>(),
                fullscreenFooterRef: createRef<HTMLElement>(),
            };

            // Hidden HUD in phone-portrait: track info marks data-hud-hidden="true", footer is inert.
            await act(async () => {
                root.render(
                    React.createElement(FullscreenLyricsHud, {
                        ...baseProps,
                        isTablet: false,
                        isPhoneLandscape: false,
                    }),
                );
            });
            expect(container.querySelector('[data-testid="android-fullscreen-track-info"]')?.getAttribute('data-hud-hidden')).toBe('true');
            expect(container.querySelector('[data-testid="android-player-footer"]')?.hasAttribute('inert')).toBe(true);
            expect(container.querySelector('[data-testid="android-player-back"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="android-dual-like-row"]')).not.toBeNull();

            // Visible HUD in phone-landscape: uses compact landscape strip without separate PlayerDualLikeRow.
            await act(async () => {
                root.render(
                    React.createElement(FullscreenLyricsHud, {
                        ...baseProps,
                        hudVisible: true,
                        isTablet: false,
                        isPhoneLandscape: true,
                    }),
                );
            });
            expect(container.querySelector('[data-testid="android-fullscreen-track-info"]')?.getAttribute('data-hud-hidden')).toBe('false');
            expect(container.querySelector('[data-testid="android-player-footer"]')?.hasAttribute('inert')).toBe(false);
            expect(container.querySelector('[data-testid="android-dual-like-row"]')).toBeNull();
            expect(container.querySelector('.android-landscape-actions-strip')).not.toBeNull();

            // Visible HUD in tablet mode: uses tablet dock with stage mode toggle.
            await act(async () => {
                root.render(
                    React.createElement(FullscreenLyricsHud, {
                        ...baseProps,
                        hudVisible: true,
                        isTablet: true,
                        isPhoneLandscape: false,
                    }),
                );
            });
            expect(container.querySelector('.android-utility-dock')).not.toBeNull();
            expect(container.querySelector('[data-testid="android-stage-mode-toggle"]')).not.toBeNull();
        });

        it('uses adaptive header track-info width on tablet and phone-landscape instead of fixed 420-560px caps', async () => {
            const baseProps = {
                isDaylight: false,
                isFullscreenHudExiting: false,
                isFullscreenHudInteractive: true,
                headerArtwork: '',
                currentSongName: 'A Very Long Multilingual Track Title With Extended Subtitle (Remastered 2026)',
                artistLabel: 'Orchestra Ensemble',
                currentTime: motionValue(5),
                safeDuration: 150,
                onSeek: vi.fn(),
                onBack: vi.fn(),
                onOpenSettings: vi.fn(),
                likeState: makeLikeState(),
                transport: makeTransportState(),
                actions: makeActionBarState(),
                fullscreenHeaderRef: createRef<HTMLElement>(),
                fullscreenBackRef: createRef<HTMLButtonElement>(),
                fullscreenSettingsRef: createRef<HTMLButtonElement>(),
                fullscreenFooterRef: createRef<HTMLElement>(),
            };

            // Tablet visible HUD: fills flex-1 space without fixed max-w-[460px].
            await act(async () => {
                root.render(React.createElement(FullscreenLyricsHud, {
                    ...baseProps,
                    hudVisible: true,
                    isTablet: true,
                    isPhoneLandscape: false,
                }));
            });
            const tabletVisibleInfo = container.querySelector('[data-testid="android-fullscreen-track-info"]') as HTMLElement;
            expect(tabletVisibleInfo.className).toContain('flex-1');
            expect(tabletVisibleInfo.className).not.toContain('max-w-[460px]');
            expect(tabletVisibleInfo.className).not.toContain('max-w-[560px]');

            // Tablet hidden HUD: uses responsive viewport cap.
            await act(async () => {
                root.render(React.createElement(FullscreenLyricsHud, {
                    ...baseProps,
                    hudVisible: false,
                    isTablet: true,
                    isPhoneLandscape: false,
                }));
            });
            const tabletHiddenInfo = container.querySelector('[data-testid="android-fullscreen-track-info"]') as HTMLElement;
            expect(tabletHiddenInfo.className).toContain('max-w-[min(80vw,1080px)]');
            expect(tabletHiddenInfo.className).not.toContain('max-w-[560px]');

            // Phone-landscape visible HUD: fills flex-1 space without fixed max-w-[420px].
            await act(async () => {
                root.render(React.createElement(FullscreenLyricsHud, {
                    ...baseProps,
                    hudVisible: true,
                    isTablet: false,
                    isPhoneLandscape: true,
                }));
            });
            const landscapeVisibleInfo = container.querySelector('[data-testid="android-fullscreen-track-info"]') as HTMLElement;
            expect(landscapeVisibleInfo.className).not.toContain('max-w-[420px]');

            // Phone-landscape hidden HUD: uses responsive viewport cap.
            await act(async () => {
                root.render(React.createElement(FullscreenLyricsHud, {
                    ...baseProps,
                    hudVisible: false,
                    isTablet: false,
                    isPhoneLandscape: true,
                }));
            });
            const landscapeHiddenInfo = container.querySelector('[data-testid="android-fullscreen-track-info"]') as HTMLElement;
            expect(landscapeHiddenInfo.className).toContain('max-w-[min(82vw,680px)]');
            expect(landscapeHiddenInfo.className).not.toContain('max-w-[420px]');
        });
    });
});
