// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ANDROID_FOLD_POSTURE_CHANGED_EVENT,
    ANDROID_INSETS_CHANGED_EVENT,
    type AndroidFoldPostureState,
} from '../../../src/utils/android/nativePlugin';
import {
    readSafeAreaTopPx,
    useSafeAreaInsetsPx,
    type SafeAreaInsetsPx,
} from '../../../src/components/android/androidVirtualLayout';
import {
    DEFAULT_ANDROID_FOLD_POSTURE,
    resolveAndroidFoldLayout,
    resolveAndroidGridColumns,
} from '../../../src/utils/android/viewport';
import { useAndroidViewport, type AndroidViewportState } from '../../../src/components/android/useAndroidViewport';
import { AndroidHomeSurface } from '../../../src/components/android/AndroidHomeSurface';
import { AndroidPlayerOverlay, type AndroidPlayerOverlayProps } from '../../../src/components/android/AndroidPlayerOverlay';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';
import { useMotionSettingsStore } from '../../../src/stores/useMotionSettingsStore';
import { useThemeSettingsStore } from '../../../src/stores/useThemeSettingsStore';
import { PlayerState, type SongResult } from '../../../src/types';
import type { LibraryAccountController } from '../../../src/library/core/account/account.contract';
import type { LibraryHomeResources } from '../../../src/library/core/home/homeModel.contract';
import type { ProviderCollection } from '../../../src/types/onlineMusic';

// Unit tests for foldable posture layout resolution, useAndroidViewport fold event/DOM sync,
// AndroidHomeSurface book-mode hinge alignment, and AndroidPlayerOverlay book/tabletop stages.

vi.mock('react-i18next', async importOriginal => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
        }),
    };
});

vi.mock('../../../src/components/android/useAndroidStreamingFeeds', () => ({
    useAndroidStreamingFeeds: () => ({
        playlistSections: [],
        albumSections: [],
        recommendedSections: [],
        isLoadingAny: false,
        refreshFromStart: vi.fn(),
        refreshProvider: vi.fn(),
        loadMoreExploreSection: vi.fn(),
        loadMoreProviderAlbums: vi.fn(),
    }),
}));

vi.mock('../../../src/components/android/AndroidCollectionDetail', () => ({
    AndroidCollectionDetail: ({ collection }: { collection: ProviderCollection }) => (
        React.createElement('div', { 'data-testid': 'mock-collection-detail' }, collection.name)
    ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const setWindowSize = (width: number, height: number) => {
    Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true });
    Object.defineProperty(window, 'innerHeight', { value: height, configurable: true, writable: true });
};

const clearFoldDomState = () => {
    const root = document.documentElement;
    root.removeAttribute('data-android-fold-posture');
    root.removeAttribute('data-android-fold-orientation');
    root.removeAttribute('data-android-fold-separating');
    root.removeAttribute('data-android-stage');
    root.removeAttribute('data-android-fold-aligned');
    root.removeAttribute('data-android-player-hud');
    for (const prop of [
        '--android-fold-left',
        '--android-fold-top',
        '--android-fold-right',
        '--android-fold-bottom',
        '--android-fold-width',
        '--android-fold-height',
        '--android-player-fold-left',
        '--android-player-fold-right',
        '--android-player-fold-top',
        '--android-player-fold-bottom',
        '--android-safe-top',
        '--android-safe-bottom',
        '--folia-safe-top',
        '--folia-safe-bottom',
    ]) {
        root.style.removeProperty(prop);
    }
};

const applyFoldDomState = (fold: AndroidFoldPostureState) => {
    const root = document.documentElement;
    root.setAttribute('data-android-fold-posture', fold.posture);
    root.setAttribute('data-android-fold-orientation', fold.orientation);
    root.setAttribute('data-android-fold-separating', fold.isSeparating ? 'true' : 'false');
    root.style.setProperty('--android-fold-left', `${fold.left}px`);
    root.style.setProperty('--android-fold-top', `${fold.top}px`);
    root.style.setProperty('--android-fold-right', `${fold.right}px`);
    root.style.setProperty('--android-fold-bottom', `${fold.bottom}px`);
    root.style.setProperty('--android-fold-width', `${fold.width}px`);
    root.style.setProperty('--android-fold-height', `${fold.height}px`);
};

const BOOK_FOLD: AndroidFoldPostureState = {
    posture: 'book',
    orientation: 'vertical',
    isSeparating: true,
    occlusionType: 'full',
    left: 430,
    top: 0,
    right: 454,
    bottom: 840,
    width: 24,
    height: 840,
};

const TABLETOP_FOLD: AndroidFoldPostureState = {
    posture: 'tabletop',
    orientation: 'horizontal',
    isSeparating: true,
    occlusionType: 'none',
    left: 0,
    top: 410,
    right: 900,
    bottom: 430,
    width: 900,
    height: 20,
};

const makeSong = (): SongResult => ({
    id: 'fold-track-1',
    name: 'Hinge Nocturne',
    artists: [{ name: 'Folia Ensemble' }],
    album: { name: 'Dual Pane', picUrl: 'https://example.com/cover.jpg' },
    durationMs: 205000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: 'fold-track-1' },
} as unknown as SongResult);

const makeHomeResources = (): LibraryHomeResources => {
    const actionsSnapshot = {
        importingFolder: false,
        refreshingFolders: false,
        progressText: '',
    };
    return {
        actions: {
            subscribe: () => () => undefined,
            getSnapshot: () => actionsSnapshot,
            importFolder: vi.fn(),
            refreshFolders: vi.fn(),
        },
    } as unknown as LibraryHomeResources;
};

const makeAccountController = (): LibraryAccountController => {
    const snapshot = {
        activeProviderId: 'netease',
        providers: [{
            providerId: 'netease',
            displayName: 'NetEase',
            shortName: 'NetEase',
            availability: { configured: true },
            requiresAccount: false,
            status: 'anonymous',
            user: null,
            collections: [],
        }],
    };
    return {
        subscribe: () => () => undefined,
        getSnapshot: () => snapshot,
        openLogin: vi.fn(),
        logout: vi.fn(),
    } as unknown as LibraryAccountController;
};

describe('resolveAndroidFoldLayout & resolveAndroidGridColumns', () => {
    it('returns flat defaults when posture is flat or omitted', () => {
        const layout = resolveAndroidFoldLayout(1280, 800, DEFAULT_ANDROID_FOLD_POSTURE);
        expect(layout).toEqual({
            posture: 'flat',
            isBookSplitEligible: false,
            isTabletopEligible: false,
            leftPaneWidth: 0,
            rightPaneWidth: 0,
            hingeGapWidth: 0,
            topStageHeight: 0,
            bottomControlHeight: 0,
            hingeGapHeight: 0,
        });
        expect(resolveAndroidGridColumns(1480, 924, false, DEFAULT_ANDROID_FOLD_POSTURE)).toBe(6);
        expect(resolveAndroidGridColumns(1480, 924, true, DEFAULT_ANDROID_FOLD_POSTURE)).toBe(4);
    });

    it('enables book split only when both left and right halves are >= 320px and enforces >= 16px hinge gap', () => {
        const eligible = resolveAndroidFoldLayout(900, 840, BOOK_FOLD);
        expect(eligible.isBookSplitEligible).toBe(true);
        expect(eligible.isTabletopEligible).toBe(false);
        expect(eligible.leftPaneWidth).toBe(430);
        expect(eligible.rightPaneWidth).toBe(446);
        expect(eligible.hingeGapWidth).toBe(24);

        const zeroWidthHinge = resolveAndroidFoldLayout(900, 840, {
            ...BOOK_FOLD,
            left: 450,
            right: 450,
            width: 0,
        });
        expect(zeroWidthHinge.isBookSplitEligible).toBe(true);
        expect(zeroWidthHinge.hingeGapWidth).toBe(16);

        const tooNarrow = resolveAndroidFoldLayout(620, 840, {
            ...BOOK_FOLD,
            left: 300,
            right: 320,
            width: 20,
        });
        expect(tooNarrow.isBookSplitEligible).toBe(false);
        expect(tooNarrow.hingeGapWidth).toBe(0);

        // Unopened book posture prefers even columns to avoid bisecting a center card on the hinge.
        expect(resolveAndroidGridColumns(900, 840, false, BOOK_FOLD)).toBe(4);
        expect(resolveAndroidGridColumns(900, 840, false, BOOK_FOLD, false)).toBe(4);

        // Opened book split calculates columns from actual left-pane available width with/without 216px rail.
        expect(resolveAndroidGridColumns(900, 840, true, BOOK_FOLD, true)).toBe(1); // 430 - 216 = 214 < 320
        expect(resolveAndroidGridColumns(900, 840, true, BOOK_FOLD, false)).toBe(2); // 430 in [320, 559]
        expect(resolveAndroidGridColumns(680, 760, true, {
            ...BOOK_FOLD,
            left: 332,
            right: 348,
            width: 16,
            bottom: 760,
            height: 760,
        }, false)).toBe(2); // 332 in [320, 559]

        const wideBookFold: AndroidFoldPostureState = {
            ...BOOK_FOLD,
            left: 600,
            right: 620,
            width: 20,
        };
        expect(resolveAndroidGridColumns(1220, 840, true, wideBookFold, true)).toBe(2); // 600 - 216 = 384
        expect(resolveAndroidGridColumns(1220, 840, true, wideBookFold, false)).toBe(3); // 600 >= 560

        const extraWideBookFold: AndroidFoldPostureState = {
            ...BOOK_FOLD,
            left: 800,
            right: 820,
            width: 20,
        };
        expect(resolveAndroidGridColumns(1620, 900, true, extraWideBookFold, true)).toBe(3); // 800 - 216 = 584 >= 560

        // SM-X900 tablet landscape remains 6/4 regardless of hasLeftRail argument.
        expect(resolveAndroidGridColumns(1480, 924, false, DEFAULT_ANDROID_FOLD_POSTURE, false)).toBe(6);
        expect(resolveAndroidGridColumns(1480, 924, true, DEFAULT_ANDROID_FOLD_POSTURE, false)).toBe(4);
    });

    it('enables tabletop split only when top stage and bottom controls are both >= 220px', () => {
        const eligible = resolveAndroidFoldLayout(900, 840, TABLETOP_FOLD);
        expect(eligible.isTabletopEligible).toBe(true);
        expect(eligible.isBookSplitEligible).toBe(false);
        expect(eligible.topStageHeight).toBe(410);
        expect(eligible.bottomControlHeight).toBe(410);
        expect(eligible.hingeGapHeight).toBe(20);

        const tooShort = resolveAndroidFoldLayout(900, 420, {
            ...TABLETOP_FOLD,
            top: 200,
            bottom: 220,
            height: 20,
        });
        expect(tooShort.isTabletopEligible).toBe(false);
        expect(tooShort.hingeGapHeight).toBe(0);
    });
});

describe('useAndroidViewport foldable posture sync', () => {
    let container: HTMLDivElement;
    let root: Root;
    let rafQueue: Map<number, FrameRequestCallback>;
    let nextRafId: number;

    beforeEach(() => {
        clearFoldDomState();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        rafQueue = new Map<number, FrameRequestCallback>();
        nextRafId = 1;
        vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => {
            const id = nextRafId;
            nextRafId += 1;
            rafQueue.set(id, cb);
            return id;
        }));
        vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => {
            rafQueue.delete(id);
        }));
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        clearFoldDomState();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    const flushRaf = async () => {
        const pending = Array.from(rafQueue.entries());
        rafQueue.clear();
        await act(async () => {
            for (const [, cb] of pending) {
                cb(16);
            }
        });
    };

    it('reads initial fold posture from DOM fallback, responds to custom events, and deduplicates identical snapshots', async () => {
        setWindowSize(900, 840);
        applyFoldDomState(BOOK_FOLD);

        let renderCount = 0;
        const latestRef: { current: AndroidViewportState | null } = { current: null };
        const Probe = () => {
            renderCount += 1;
            const current = useAndroidViewport();
            latestRef.current = current;
            return React.createElement('div', null, current.fold.posture);
        };

        await act(async () => {
            root.render(React.createElement(Probe));
        });
        expect(renderCount).toBe(1);
        expect(latestRef.current?.fold).toEqual({
            ...BOOK_FOLD,
            occlusionType: 'none',
        });

        // Identical fold payload via event must not trigger an extra render.
        window.dispatchEvent(new CustomEvent(ANDROID_FOLD_POSTURE_CHANGED_EVENT, {
            detail: { ...BOOK_FOLD, occlusionType: 'none' },
        }));
        await flushRaf();
        expect(renderCount).toBe(1);

        // Transition to tabletop updates fold state once via rAF.
        applyFoldDomState(TABLETOP_FOLD);
        window.dispatchEvent(new CustomEvent(ANDROID_FOLD_POSTURE_CHANGED_EVENT, {
            detail: TABLETOP_FOLD,
        }));
        await flushRaf();
        expect(renderCount).toBe(2);
        expect(latestRef.current?.fold).toEqual(TABLETOP_FOLD);
    });
});

describe('AndroidHomeSurface & AndroidPlayerOverlay multi-posture layouts', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        clearFoldDomState();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        useThemeSettingsStore.setState({ isDaylight: false });
        useMotionSettingsStore.setState(state => ({
            reducedMotionSurfaces: {
                ...state.reducedMotionSurfaces,
                uiMicroMotion: true,
            },
            followSystemReducedMotion: false,
            systemPrefersReducedMotion: false,
        }));
        useAndroidUiStore.setState({
            activeSection: 'folia',
            selectedCollection: null,
            stageStyle: 'auto',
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
        clearFoldDomState();
        vi.restoreAllMocks();
    });

    const createPlayerProps = (overrides: Partial<AndroidPlayerOverlayProps> = {}): AndroidPlayerOverlayProps => ({
        currentSong: makeSong(),
        coverUrl: 'https://example.com/cover.jpg',
        playerState: PlayerState.PLAYING,
        currentTime: motionValue(24),
        duration: 205,
        loopMode: 'all',
        isLiked: false,
        isLocalLiked: false,
        visualizerMode: 'classic',
        audioQuality: 'lossless',
        playQueue: [makeSong()],
        onBack: vi.fn(),
        onTogglePlay: vi.fn(),
        onPrevTrack: vi.fn(),
        onNextTrack: vi.fn(),
        onSeek: vi.fn(),
        onToggleLoop: vi.fn(),
        onToggleLike: vi.fn(),
        onToggleLocalLike: vi.fn(),
        onToggleCloudLike: vi.fn(),
        onVisualizerModeChange: vi.fn(),
        onAudioQualityChange: vi.fn(),
        onPlaySong: vi.fn(),
        onOpenLattice: vi.fn(),
        onOpenSettings: vi.fn(),
        ...overrides,
    });

    it('aligns AndroidHomeSurface detail slot to book right half with hinge gap and falls back to 436px in flat mode', async () => {
        const collection: ProviderCollection = {
            id: 'pl-1',
            providerId: 'netease',
            type: 'playlist',
            name: 'Foldable Favorites',
            trackCount: 12,
        };
        useAndroidUiStore.setState({ selectedCollection: collection });

        setWindowSize(900, 840);
        applyFoldDomState(BOOK_FOLD);

        await act(async () => {
            root.render(React.createElement(AndroidHomeSurface, {
                account: makeAccountController(),
                homeResources: makeHomeResources(),
                user: null,
                playlists: [collection],
                localSongs: [],
                localPlaylists: [],
                onRefreshLocalPlaylists: vi.fn(),
                onRefreshLocalSongs: vi.fn(),
                onPlaySong: vi.fn(),
                onBackToPlayer: vi.fn(),
                onRefreshUser: vi.fn(),
            }));
        });

        const detailSlot = container.querySelector('[data-testid="android-collection-detail-slot"]') as HTMLElement;
        const hingeGap = container.querySelector('[data-testid="android-fold-hinge-gap"]') as HTMLElement;
        expect(detailSlot).not.toBeNull();
        expect(detailSlot.getAttribute('data-layout-mode')).toBe('split');
        expect(detailSlot.getAttribute('data-fold-aligned')).toBe('book');
        expect(detailSlot.style.width).toBe('446px');
        expect(hingeGap).not.toBeNull();
        expect(hingeGap.style.width).toBe('24px');

        // Switch to flat tablet-landscape: restores default 436px detail split pane and removes hinge gap.
        await act(async () => {
            root.unmount();
        });
        root = createRoot(container);
        clearFoldDomState();
        setWindowSize(1480, 924);

        await act(async () => {
            root.render(React.createElement(AndroidHomeSurface, {
                account: makeAccountController(),
                homeResources: makeHomeResources(),
                user: null,
                playlists: [collection],
                localSongs: [],
                localPlaylists: [],
                onRefreshLocalPlaylists: vi.fn(),
                onRefreshLocalSongs: vi.fn(),
                onPlaySong: vi.fn(),
                onBackToPlayer: vi.fn(),
                onRefreshUser: vi.fn(),
            }));
        });

        const flatDetailSlot = container.querySelector('[data-testid="android-collection-detail-slot"]') as HTMLElement;
        expect(flatDetailSlot.style.width).toContain('436px');
        expect(flatDetailSlot.getAttribute('data-fold-aligned')).toBeNull();
        expect(container.querySelector('[data-testid="android-fold-hinge-gap"]')).toBeNull();
        expect(container.querySelector('[data-testid="android-left-rail"]')).not.toBeNull();
    });

    it('switches to left-pane-constrained bottom nav and mini-player when book left pane < 576px, and retains left rail when >= 576px', async () => {
        const collection: ProviderCollection = {
            id: 'pl-narrow-book',
            providerId: 'netease',
            type: 'playlist',
            name: 'Narrow Book Split',
            trackCount: 8,
        };
        useAndroidUiStore.setState({ selectedCollection: collection });

        // Fold6 book split (884x737, leftPaneWidth = 434 < 576) -> switches to bottom nav + constrains right edge.
        const fold6Book: AndroidFoldPostureState = {
            posture: 'book',
            orientation: 'vertical',
            isSeparating: true,
            occlusionType: 'none',
            left: 434,
            top: 0,
            right: 450,
            bottom: 737,
            width: 16,
            height: 737,
        };
        setWindowSize(884, 737);
        applyFoldDomState(fold6Book);

        await act(async () => {
            root.render(React.createElement(AndroidHomeSurface, {
                account: makeAccountController(),
                homeResources: makeHomeResources(),
                user: null,
                playlists: [collection],
                localSongs: [],
                localPlaylists: [],
                currentTrack: makeSong(),
                onRefreshLocalPlaylists: vi.fn(),
                onRefreshLocalSongs: vi.fn(),
                onPlaySong: vi.fn(),
                onTogglePlayback: vi.fn(),
                onBackToPlayer: vi.fn(),
                onRefreshUser: vi.fn(),
            }));
        });

        expect(container.querySelector('[data-testid="android-left-rail"]')).toBeNull();
        const bottomNav = container.querySelector<HTMLElement>('.android-bottom-nav');
        expect(bottomNav).not.toBeNull();
        expect(bottomNav?.getAttribute('data-fold-constrained')).toBe('book');
        expect(bottomNav?.style.right).toBe('calc(450px)');

        const miniPlayer = container.querySelector<HTMLElement>('[data-testid="android-mini-player"]');
        expect(miniPlayer).not.toBeNull();
        expect(miniPlayer?.style.left).toBe('calc(var(--folia-safe-left) + 16px)');
        expect(miniPlayer?.style.right).toMatch(/^calc\((450px \+ 16px|466px)\)$/);
        expect(miniPlayer?.style.bottom).toBe('calc(var(--folia-safe-bottom) + 62px)');

        // Wide book split (leftPaneWidth = 600 >= 576) -> preserves left rail.
        await act(async () => {
            root.unmount();
        });
        root = createRoot(container);
        clearFoldDomState();
        const wideBook: AndroidFoldPostureState = {
            posture: 'book',
            orientation: 'vertical',
            isSeparating: true,
            occlusionType: 'none',
            left: 600,
            top: 0,
            right: 620,
            bottom: 840,
            width: 20,
            height: 840,
        };
        setWindowSize(1220, 840);
        applyFoldDomState(wideBook);

        await act(async () => {
            root.render(React.createElement(AndroidHomeSurface, {
                account: makeAccountController(),
                homeResources: makeHomeResources(),
                user: null,
                playlists: [collection],
                localSongs: [],
                localPlaylists: [],
                currentTrack: makeSong(),
                onRefreshLocalPlaylists: vi.fn(),
                onRefreshLocalSongs: vi.fn(),
                onPlaySong: vi.fn(),
                onTogglePlayback: vi.fn(),
                onBackToPlayer: vi.fn(),
                onRefreshUser: vi.fn(),
            }));
        });

        expect(container.querySelector('[data-testid="android-left-rail"]')).not.toBeNull();
        expect(container.querySelector('.android-bottom-nav')).toBeNull();

        const css = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
        expect(css).toContain('.android-touch-home[data-android-fold-posture="book"] .android-mobile-subtabs-strip .android-subtabs.is-compact .android-tab-short');
    });

    it('aligns AndroidPlayerOverlay split-landscape to fold-left in book mode and switches to tabletop lower deck in tabletop mode', async () => {
        setWindowSize(900, 840);
        applyFoldDomState(BOOK_FOLD);

        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, createPlayerProps()));
        });

        expect(document.documentElement.getAttribute('data-android-stage')).toBe('split-landscape');
        expect(document.documentElement.getAttribute('data-android-fold-aligned')).toBe('book');
        const splitLeft = container.querySelector('[data-testid="android-split-stage-left"]') as HTMLElement;
        expect(splitLeft).not.toBeNull();
        expect(splitLeft.getAttribute('data-fold-aligned')).toBe('book');
        expect(splitLeft.style.width).toBe('var(--folia-split-stage-left-width, 42%)');
        expect(splitLeft.style.getPropertyValue('--folia-split-stage-left-width')).toBe('var(--android-player-fold-left, var(--android-fold-left))');
        // 物理折痕宽 24px >= 16px，不应写入额外播放器折痕偏移变量。
        expect(document.documentElement.style.getPropertyValue('--android-player-fold-left')).toBe('');
        expect(document.documentElement.style.getPropertyValue('--android-player-fold-right')).toBe('');
        expect(container.querySelector('[data-testid="android-tabletop-controls"]')).toBeNull();

        // Switch to tabletop posture: activates data-android-stage='tabletop' and mounts lower control deck.
        await act(async () => {
            root.unmount();
        });
        root = createRoot(container);
        clearFoldDomState();
        setWindowSize(900, 840);
        applyFoldDomState(TABLETOP_FOLD);

        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, createPlayerProps()));
        });

        expect(document.documentElement.getAttribute('data-android-stage')).toBe('tabletop');
        expect(document.documentElement.getAttribute('data-android-fold-aligned')).toBeNull();
        const tabletopHeader = container.querySelector('[data-testid="android-tabletop-header"]') as HTMLElement;
        const tabletopControls = container.querySelector('[data-testid="android-tabletop-controls"]') as HTMLElement;
        expect(tabletopHeader).not.toBeNull();
        expect(tabletopControls).not.toBeNull();
        expect(tabletopControls.style.top).toBe('var(--android-player-fold-bottom, var(--android-fold-bottom, 50%))');
        expect(tabletopControls.className).toContain('android-player-controls-surface');
        // 物理折痕高 20px >= 16px，不应写入额外播放器折痕偏移变量。
        expect(document.documentElement.style.getPropertyValue('--android-player-fold-top')).toBe('');
        expect(document.documentElement.style.getPropertyValue('--android-player-fold-bottom')).toBe('');
        expect(container.querySelector('[data-testid="android-player-header"]')).toBeNull();

        // Verify android.css preserves borderless 1A utility dock and tabletop/book stage framing rules.
        const css = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
        expect(css).toContain("html[data-android-stage='split-landscape'][data-android-fold-aligned='book'] [data-testid='player-visual-surface']");
        expect(css).toContain('--folia-split-stage-inset-left: var(--android-player-fold-right, var(--android-fold-right, 42%))');
        expect(css).toContain("html[data-android-stage='tabletop'] [data-testid='player-visual-surface'] [data-visualizer-safe-area='true']");
        expect(css).toContain('bottom: calc(100% - var(--android-player-fold-top, var(--android-fold-top, 50%))) !important;');
        expect(css).toContain('.android-utility-dock');
    });

    it('reads top/bottom safe-area insets via readSafeAreaTopPx and useSafeAreaInsetsPx and drives net-height compact thresholds', async () => {
        document.documentElement.style.setProperty('--android-safe-top', '28px');
        document.documentElement.style.setProperty('--android-safe-bottom', '24px');
        expect(readSafeAreaTopPx()).toBe(28);

        let latestInsets: SafeAreaInsetsPx | null = null;
        const InsetsProbe = () => {
            latestInsets = useSafeAreaInsetsPx();
            return React.createElement('div', null, `${latestInsets.top}:${latestInsets.bottom}`);
        };
        await act(async () => {
            root.render(React.createElement(InsetsProbe));
        });
        expect(latestInsets).toEqual({ top: 28, bottom: 24 });

        await act(async () => {
            document.documentElement.style.setProperty('--android-safe-top', '32px');
            document.documentElement.style.setProperty('--android-safe-bottom', '34px');
            window.dispatchEvent(new Event(ANDROID_INSETS_CHANGED_EVENT));
        });
        expect(latestInsets).toEqual({ top: 32, bottom: 34 });

        // 书本态 884×737 扣除上下安全区 (28+24=52 -> 净高 685 < 690) 进入紧凑态，且 0px 折痕输出对称 16px 缓冲区。
        await act(async () => {
            root.unmount();
        });
        root = createRoot(container);
        clearFoldDomState();
        document.documentElement.style.setProperty('--android-safe-top', '28px');
        document.documentElement.style.setProperty('--android-safe-bottom', '24px');
        setWindowSize(884, 737);
        applyFoldDomState({
            posture: 'book',
            orientation: 'vertical',
            isSeparating: true,
            occlusionType: 'none',
            left: 442,
            top: 0,
            right: 442,
            bottom: 737,
            width: 0,
            height: 737,
        });

        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, createPlayerProps()));
        });

        const splitLeft = container.querySelector('[data-testid="android-split-stage-left"]') as HTMLElement;
        expect(splitLeft.getAttribute('data-compact-split')).toBe('true');
        expect(document.documentElement.style.getPropertyValue('--android-player-fold-left')).toBe('434px');
        expect(document.documentElement.style.getPropertyValue('--android-player-fold-right')).toBe('450px');

        // 卸载时完整清理播放页折痕避让 CSS 变量。
        await act(async () => {
            root.unmount();
        });
        expect(document.documentElement.style.getPropertyValue('--android-player-fold-left')).toBe('');
        expect(document.documentElement.style.getPropertyValue('--android-player-fold-right')).toBe('');

        // 竖折机桌面态 390×600 (safe-top 32, safe-bottom 34, 0px 折痕) 输出对称 16px 缓冲区并判定紧凑底栏。
        root = createRoot(container);
        clearFoldDomState();
        document.documentElement.style.setProperty('--android-safe-top', '32px');
        document.documentElement.style.setProperty('--android-safe-bottom', '34px');
        setWindowSize(390, 600);
        applyFoldDomState({
            posture: 'tabletop',
            orientation: 'horizontal',
            isSeparating: true,
            occlusionType: 'none',
            left: 0,
            top: 300,
            right: 390,
            bottom: 300,
            width: 390,
            height: 0,
        });

        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, createPlayerProps()));
        });

        const tabletopControls = container.querySelector('[data-testid="android-tabletop-controls"]') as HTMLElement;
        expect(tabletopControls).not.toBeNull();
        expect(tabletopControls.style.paddingTop).toBe('10px');
        expect(document.documentElement.style.getPropertyValue('--android-player-fold-top')).toBe('292px');
        expect(document.documentElement.style.getPropertyValue('--android-player-fold-bottom')).toBe('308px');

        // SM-X900 平板横屏 1480×924 在真实安全区 (32+24=56 -> 净高 868 >= 690) 下维持非紧凑分屏，且不残留折痕变量。
        await act(async () => {
            root.unmount();
        });
        root = createRoot(container);
        clearFoldDomState();
        document.documentElement.style.setProperty('--android-safe-top', '32px');
        document.documentElement.style.setProperty('--android-safe-bottom', '24px');
        setWindowSize(1480, 924);
        useAndroidUiStore.setState({ stageStyle: 'auto' });

        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, createPlayerProps()));
        });
        const tabletSplit = container.querySelector('[data-testid="android-split-stage-left"]') as HTMLElement;
        expect(tabletSplit.getAttribute('data-compact-split')).toBe('false');
        expect(document.documentElement.style.getPropertyValue('--android-player-fold-left')).toBe('');
        expect(document.documentElement.style.getPropertyValue('--android-player-fold-top')).toBe('');
    });
});
