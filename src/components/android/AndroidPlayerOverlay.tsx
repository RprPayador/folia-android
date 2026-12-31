import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useIsPresent } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { PlayerState } from '../../types';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import { getSongAlbumLabel, getSongArtistLabel, getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import { useOnlineProviderAccountStore } from '../../stores/useOnlineProviderAccountStore';
import { useBottomDockStore } from '../../stores/useBottomDockStore';
import { useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import { resolveAndroidHudFallbackFooterHeightPx } from '../../utils/playerBottomBarLayout';
import { canOpenPlaylistPickerFor, openAddSongsToPlaylist } from '../../stores/useAddToPlaylistStore';
import { useWallChromeIdle } from '../wall/useWallChromeIdle';
import { useReducedMotionFor } from '../../hooks/useReducedMotionFor';
import { schedulePrewarmLatticeLyricsChunk } from '../app/lattice/lyrics/prewarmLatticeLyrics';
import { resolveAndroidDualLikeState } from './androidLikeState';
import { useAndroidUiStore } from './androidUiStore';
import { useSafeAreaInsetsPx } from './androidVirtualLayout';
import { useAndroidViewport } from './useAndroidViewport';
import { resolveAndroidFoldLayout } from '../../utils/android/viewport';
import { AudioQualitySheet } from './player/AudioQualitySheet';
import { FullscreenLyricsHud } from './player/FullscreenLyricsHud';
import { LyricStyleSheet } from './player/LyricStyleSheet';
import { PlayQueueSheet } from './player/PlayQueueSheet';
import {
    buildPlayerLikeControlState,
    type PlayerActionBarState,
    type PlayerTransportControlState,
} from './player/PlayerControlPrimitives';
import { SplitStageLeftPanel } from './player/SplitStageLeftPanel';
import { TabletopStageHud } from './player/TabletopStageHud';
import {
    FULLSCREEN_HUD_EXIT_MS,
    HEADER_ARTWORK_PX,
    LARGE_ARTWORK_PX,
    type AndroidPlayerOverlayProps,
} from './player/playerUtils';
import './android.css';

export { AndroidScrubber } from './player/AndroidScrubber';
export {
    FULLSCREEN_HUD_EXIT_MS,
    resolveFullscreenTrackInfoLayout,
    type AndroidPlayerOverlayProps,
    type FullscreenTrackInfoLayout,
} from './player/playerUtils';

// Touch-first Android Player HUD: fullscreen lyrics by default on phones/portrait, toggleable Split Stage on tablet landscape.
// 空闲时钟仍由 useWallChromeIdle 驱动：全屏态播放中且无面板打开时，空闲 3.5 秒后隐藏顶底交互控件并设为 inert，
// 左上角曲目信息平滑移至安全区边角；平板横屏分屏左栏在空闲 3.5 秒后保持封面与歌名/歌手/专辑信息 100% 常驻可见且无障碍可读，
// 仅对 4 组操作控件容器（顶栏、喜欢行、进度条与播控、底部工具栏）施加透明/不可交互/inert/aria-hidden，由 hudFocusTargets 在焦点停留时暂停隐藏，任意交互或焦点进入时平滑恢复。
// 分屏的左栏常驻挂载、靠 transform 滑进滑出（合成器动画），全屏顶底栏切回分屏时立即失活并在 220ms 内平滑淡出，
// 与右边的歌词层 420ms 几何过渡自然衔接。

const ANDROID_SPLIT_COMPACT_EFFECTIVE_HEIGHT_PX = 690;
const ANDROID_TABLETOP_COMPACT_EFFECTIVE_HEIGHT_PX = 320;
const PLAYER_FOLD_CSS_VARS = [
    '--android-player-fold-left',
    '--android-player-fold-right',
    '--android-player-fold-top',
    '--android-player-fold-bottom',
] as const;

const FULLSCREEN_HUD_CSS_VARS = [
    '--android-fullscreen-hud-top',
    '--android-fullscreen-hud-bottom',
] as const;

const clearPlayerFoldCssVars = (root: HTMLElement): void => {
    for (const prop of PLAYER_FOLD_CSS_VARS) {
        root.style.removeProperty(prop);
    }
};

/** 测量全屏底栏实际交互控件区（不含顶部透明 scrim 留白，含 safe-bottom）距视口底边的占用高度。 */
const measureFullscreenFooterOccupiedHeightPx = (footer: HTMLElement | null): number | null => {
    if (!footer) return null;
    const footerRect = footer.getBoundingClientRect();
    if (footerRect.height <= 0) return null;
    const content = footer.firstElementChild;
    if (content instanceof HTMLElement) {
        const contentRect = content.getBoundingClientRect();
        if (contentRect.height > 0 && footerRect.bottom > contentRect.top) {
            return Math.ceil(footerRect.bottom - contentRect.top);
        }
    }
    return Math.ceil(footerRect.height);
};

const clearFullscreenHudCssVars = (root: HTMLElement): void => {
    for (const prop of FULLSCREEN_HUD_CSS_VARS) {
        root.style.removeProperty(prop);
    }
};

const AndroidPlayerOverlayInner: React.FC<AndroidPlayerOverlayProps> = props => {
    const {
        currentSong, coverUrl, playerState, currentTime, duration, loopMode, isLiked,
        isLocalLiked = false, visualizerMode, audioQuality, playQueue,
        onBack, onTogglePlay, onPrevTrack, onNextTrack, onSeek, onToggleLoop,
        onToggleLike, onToggleLocalLike, onToggleCloudLike, onVisualizerModeChange,
        onAudioQualityChange, onPlaySong, onOpenLattice, onOpenSettings,
        bgMode = 'default', hasAiTheme = false, hasCustomTheme = false, isGeneratingTheme = false,
        onSelectThemeMode, onGenerateTheme, onOpenThemePark, onOpenAiSettings, isDaylight: isDaylightProp,
    } = props;

    const { t } = useTranslation();
    const viewport = useAndroidViewport();
    const safeAreaInsets = useSafeAreaInsetsPx();
    const isPresent = useIsPresent();
    const reduceMicroMotion = useReducedMotionFor('uiMicroMotion');
    const onlineAccounts = useOnlineProviderAccountStore(state => state.accounts);
    const storeIsDaylight = useThemeSettingsStore(state => state.isDaylight);
    const isDaylight = isDaylightProp ?? storeIsDaylight;

    const stageStyle = useAndroidUiStore(state => state.stageStyle);
    const toggleStageStyle = useAndroidUiStore(state => state.toggleStageStyle);
    const classicSplitFocusListEnabled = useAndroidUiStore(state => state.classicSplitFocusListEnabled);
    const setClassicSplitFocusListEnabled = useAndroidUiStore(state => state.setClassicSplitFocusListEnabled);
    const isQueueSheetOpen = useAndroidUiStore(state => state.isQueueSheetOpen);
    const setQueueSheetOpen = useAndroidUiStore(state => state.setQueueSheetOpen);
    const isStylePickerOpen = useAndroidUiStore(state => state.isStylePickerOpen);
    const setStylePickerOpen = useAndroidUiStore(state => state.setStylePickerOpen);
    const isQualityPickerOpen = useAndroidUiStore(state => state.isQualityPickerOpen);
    const setQualityPickerOpen = useAndroidUiStore(state => state.setQualityPickerOpen);
    const keepScreenOn = useAndroidUiStore(state => state.keepScreenOn);
    const setKeepScreenOn = useAndroidUiStore(state => state.setKeepScreenOn);

    const handleCloseStylePicker = useCallback(() => setStylePickerOpen(false), [setStylePickerOpen]);
    const handleCloseQualityPicker = useCallback(() => setQualityPickerOpen(false), [setQualityPickerOpen]);
    const handleCloseQueueSheet = useCallback(() => setQueueSheetOpen(false), [setQueueSheetOpen]);
    const handleOpenStylePicker = useCallback(() => setStylePickerOpen(true), [setStylePickerOpen]);
    const handleOpenQualityPicker = useCallback(() => setQualityPickerOpen(true), [setQualityPickerOpen]);
    const handleOpenQueueSheet = useCallback(() => setQueueSheetOpen(true), [setQueueSheetOpen]);
    const handleToggleKeepScreenOn = useCallback(() => setKeepScreenOn(!keepScreenOn), [keepScreenOn, setKeepScreenOn]);
    const handleToggleClassicSplitFocus = useCallback(
        () => setClassicSplitFocusListEnabled(!classicSplitFocusListEnabled),
        [classicSplitFocusListEnabled, setClassicSplitFocusListEnabled],
    );

    const isPlaying = playerState === PlayerState.PLAYING;
    const foldLayout = resolveAndroidFoldLayout(viewport.width, viewport.height, viewport.fold);
    const isTabletop = foldLayout.isTabletopEligible;
    const isBookSplit = !isTabletop && foldLayout.isBookSplitEligible;
    const canSplitLandscape = !isTabletop && (
        isBookSplit || (viewport.isLandscape && viewport.width >= 900 && viewport.height >= 560)
    );
    const isSplitLandscape = !isTabletop && (
        isBookSplit
            ? stageStyle !== 'fullscreen'
            : (canSplitLandscape && (stageStyle === 'split' || (stageStyle === 'auto' && viewport.profile === 'tablet-landscape')))
    );
    const isBookAlignedSplit = isSplitLandscape && isBookSplit;
    const physicalBookHingeWidth = isBookAlignedSplit
        ? Math.max(viewport.fold.width, Math.max(0, viewport.fold.right - viewport.fold.left))
        : 0;
    const bookExtraHingeGap = isBookAlignedSplit
        ? Math.max(0, foldLayout.hingeGapWidth - physicalBookHingeWidth)
        : 0;
    const bookStartExtraPx = Math.floor(bookExtraHingeGap / 2);
    const bookEndExtraPx = bookExtraHingeGap - bookStartExtraPx;

    const physicalTabletopHingeHeight = isTabletop
        ? Math.max(viewport.fold.height, Math.max(0, viewport.fold.bottom - viewport.fold.top))
        : 0;
    const tabletopExtraHingeGap = isTabletop
        ? Math.max(0, foldLayout.hingeGapHeight - physicalTabletopHingeHeight)
        : 0;
    const tabletopTopExtraPx = Math.floor(tabletopExtraHingeGap / 2);
    const tabletopBottomExtraPx = tabletopExtraHingeGap - tabletopTopExtraPx;

    const effectiveSplitHeight = Math.max(0, viewport.height - safeAreaInsets.top - safeAreaInsets.bottom);
    const isCompactSplitHeight = isSplitLandscape && effectiveSplitHeight < ANDROID_SPLIT_COMPACT_EFFECTIVE_HEIGHT_PX;
    const effectiveTabletopBottomHeight = Math.max(
        0,
        foldLayout.bottomControlHeight - safeAreaInsets.bottom - tabletopBottomExtraPx,
    );
    const isCompactTabletopBottom = effectiveTabletopBottomHeight < ANDROID_TABLETOP_COMPACT_EFFECTIVE_HEIGHT_PX;
    const stageMode = isTabletop ? 'tabletop' : isSplitLandscape ? 'split-landscape' : 'fullscreen';
    const handleToggleStageStyle = useCallback(
        () => toggleStageStyle(isSplitLandscape),
        [isSplitLandscape, toggleStageStyle],
    );

    // Sync HTML attributes and player fold hinge avoidance CSS variables; release immediately on AnimatePresence exit or flat posture.
    useEffect(() => {
        const root = document.documentElement;
        if (!isPresent) {
            root.removeAttribute('data-android-stage');
            root.removeAttribute('data-android-fold-aligned');
            root.removeAttribute('data-android-player-hud');
            clearPlayerFoldCssVars(root);
            return undefined;
        }
        root.setAttribute('data-android-stage', stageMode);
        if (isBookAlignedSplit) {
            root.setAttribute('data-android-fold-aligned', 'book');
        } else {
            root.removeAttribute('data-android-fold-aligned');
        }
        clearPlayerFoldCssVars(root);
        if (isBookAlignedSplit && bookExtraHingeGap > 0) {
            const safeLeftEdge = Math.max(0, foldLayout.leftPaneWidth - bookStartExtraPx);
            const rawRightEdge = Math.max(foldLayout.leftPaneWidth, Math.min(viewport.width, viewport.fold.right));
            const safeRightEdge = Math.min(viewport.width, rawRightEdge + bookEndExtraPx);
            root.style.setProperty('--android-player-fold-left', `${safeLeftEdge}px`);
            root.style.setProperty('--android-player-fold-right', `${safeRightEdge}px`);
        } else if (isTabletop && tabletopExtraHingeGap > 0) {
            const safeTopEdge = Math.max(0, foldLayout.topStageHeight - tabletopTopExtraPx);
            const rawBottomEdge = Math.max(foldLayout.topStageHeight, Math.min(viewport.height, viewport.fold.bottom));
            const safeBottomEdge = Math.min(viewport.height, rawBottomEdge + tabletopBottomExtraPx);
            root.style.setProperty('--android-player-fold-top', `${safeTopEdge}px`);
            root.style.setProperty('--android-player-fold-bottom', `${safeBottomEdge}px`);
        }
        root.setAttribute('data-android-player-hud', 'active');
        return () => {
            root.removeAttribute('data-android-stage');
            root.removeAttribute('data-android-fold-aligned');
            root.removeAttribute('data-android-player-hud');
            clearPlayerFoldCssVars(root);
        };
    }, [
        bookEndExtraPx,
        bookExtraHingeGap,
        bookStartExtraPx,
        foldLayout.leftPaneWidth,
        foldLayout.topStageHeight,
        isBookAlignedSplit,
        isPresent,
        isTabletop,
        stageMode,
        tabletopBottomExtraPx,
        tabletopExtraHingeGap,
        tabletopTopExtraPx,
        viewport.fold.bottom,
        viewport.fold.right,
        viewport.height,
        viewport.width,
    ]);

    // Warm the Lattice lyric/Pixi JS chunk off the enter path so entering Lattice never stalls on cold eval.
    useEffect(() => schedulePrewarmLatticeLyricsChunk(400), []);

    // Auto-hide controls after 3.5s idle while playing; paused, sheet open, or focus within HUD pauses idle.
    const fullscreenHeaderRef = useRef<HTMLElement>(null);
    const fullscreenBackRef = useRef<HTMLButtonElement>(null);
    const fullscreenSettingsRef = useRef<HTMLButtonElement>(null);
    const fullscreenFooterRef = useRef<HTMLElement>(null);
    const splitTopBarRef = useRef<HTMLDivElement>(null);
    const splitLikeRowRef = useRef<HTMLDivElement>(null);
    const splitTransportRef = useRef<HTMLDivElement>(null);
    const splitActionBarRef = useRef<HTMLDivElement>(null);
    const hudFocusTargets = useMemo(() => [
        fullscreenBackRef, fullscreenSettingsRef, fullscreenFooterRef,
        splitTopBarRef, splitLikeRowRef, splitTransportRef, splitActionBarRef,
    ], []);
    const anySheetOpen = isQueueSheetOpen || isStylePickerOpen || isQualityPickerOpen;
    const hudIdle = useWallChromeIdle(isPlaying && !anySheetOpen && !isTabletop, undefined, {
        pauseOnFocusWithin: hudFocusTargets,
    });
    const hudVisible = !hudIdle;
    const splitIdleHidden = isSplitLandscape && !hudVisible;

    // Keep fullscreen HUD mounted briefly when switching back to split-landscape for 220ms fade-out.
    const [isFullscreenHudMounted, setIsFullscreenHudMounted] = useState(!isSplitLandscape && !isTabletop);
    useEffect(() => {
        if (isTabletop) {
            setIsFullscreenHudMounted(false);
            return undefined;
        }
        if (!isSplitLandscape) {
            setIsFullscreenHudMounted(true);
            return undefined;
        }
        if (!isFullscreenHudMounted) return undefined;
        if (reduceMicroMotion || !isPresent) {
            setIsFullscreenHudMounted(false);
            return undefined;
        }
        const timer = window.setTimeout(() => setIsFullscreenHudMounted(false), FULLSCREEN_HUD_EXIT_MS);
        return () => window.clearTimeout(timer);
    }, [isFullscreenHudMounted, isPresent, isSplitLandscape, isTabletop, reduceMicroMotion]);

    const showFullscreenHud = !isTabletop && (!isSplitLandscape || (isFullscreenHudMounted && !reduceMicroMotion && isPresent));
    const isFullscreenHudExiting = !isTabletop && isSplitLandscape && showFullscreenHud;
    const isFullscreenStage = stageMode === 'fullscreen';

    // Sync fullscreen HUD visibility state on <html> so foreground lyric safe-area avoids HUD when visible and expands when idle-hidden.
    useEffect(() => {
        const root = document.documentElement;
        if (!isPresent || !isFullscreenStage) {
            root.removeAttribute('data-android-fullscreen-hud-visible');
            return undefined;
        }
        root.setAttribute(
            'data-android-fullscreen-hud-visible',
            hudVisible && !isFullscreenHudExiting ? 'true' : 'false',
        );
        return () => {
            root.removeAttribute('data-android-fullscreen-hud-visible');
        };
    }, [hudVisible, isFullscreenHudExiting, isFullscreenStage, isPresent]);

    // Measure actual fullscreen header/footer heights via ResizeObserver and publish CSS variables for foreground safe-area avoidance.
    useEffect(() => {
        const root = document.documentElement;
        if (!isPresent || !isFullscreenStage) {
            clearFullscreenHudCssVars(root);
            return undefined;
        }

        const headerEl = fullscreenHeaderRef.current;
        const footerEl = fullscreenFooterRef.current;
        let lastTopPx = -1;
        let lastBottomPx = -1;

        const syncHudInsets = () => {
            const topHeight = headerEl ? Math.max(0, Math.ceil(headerEl.getBoundingClientRect().height)) : 0;
            const bottomHeight = footerEl ? Math.max(0, Math.ceil(footerEl.getBoundingClientRect().height)) : 0;
            if (topHeight !== lastTopPx) {
                lastTopPx = topHeight;
                root.style.setProperty('--android-fullscreen-hud-top', `${topHeight}px`);
            }
            if (bottomHeight !== lastBottomPx) {
                lastBottomPx = bottomHeight;
                root.style.setProperty('--android-fullscreen-hud-bottom', `${bottomHeight}px`);
            }
        };

        syncHudInsets();

        let observer: ResizeObserver | null = null;
        if (typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(syncHudInsets);
            if (headerEl) observer.observe(headerEl);
            if (footerEl) observer.observe(footerEl);
        }

        window.addEventListener('resize', syncHudInsets, { passive: true });
        const vv = window.visualViewport;
        vv?.addEventListener('resize', syncHudInsets, { passive: true });

        return () => {
            observer?.disconnect();
            window.removeEventListener('resize', syncHudInsets);
            vv?.removeEventListener('resize', syncHudInsets);
            clearFullscreenHudCssVars(root);
        };
    }, [isFullscreenStage, isPresent, showFullscreenHud]);
    const rawArtwork = coverUrl || (currentSong ? getSongCoverUrl(currentSong) : '') || '';
    const artistLabel = currentSong ? (getSongArtistLabel(currentSong) || t('player.unknownArtist')) : '';
    const safeDuration = Number.isFinite(duration) && duration > 0
        ? duration
        : Math.max(0, (currentSong?.durationMs ?? 0) / 1000);
    const isPhoneLandscape = !viewport.isTablet && viewport.isLandscape;
    const isCompactLandscapeSheet = isPhoneLandscape || viewport.height <= 480;

    const [measuredFooterHeightPx, setMeasuredFooterHeightPx] = useState<number | null>(null);

    // Observe the mounted fullscreen footer height so subtitles stay cleanly above controls across form factors.
    useEffect(() => {
        if (!isPresent || stageMode !== 'fullscreen' || !showFullscreenHud) {
            setMeasuredFooterHeightPx(null);
            return undefined;
        }
        const footer = fullscreenFooterRef.current;
        if (!footer) {
            setMeasuredFooterHeightPx(null);
            return undefined;
        }
        const syncFooterHeight = () => {
            const measured = measureFullscreenFooterOccupiedHeightPx(footer);
            setMeasuredFooterHeightPx(prev => (prev === measured ? prev : measured));
        };
        syncFooterHeight();
        if (typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const observer = new ResizeObserver(syncFooterHeight);
        observer.observe(footer);
        if (footer.firstElementChild instanceof HTMLElement) {
            observer.observe(footer.firstElementChild);
        }
        return () => observer.disconnect();
    }, [isPhoneLandscape, isPresent, safeAreaInsets.bottom, showFullscreenHud, stageMode, viewport.isTablet]);

    const fallbackFooterHeightPx = resolveAndroidHudFallbackFooterHeightPx({
        isTablet: viewport.isTablet,
        isPhoneLandscape,
        safeBottomPx: safeAreaInsets.bottom,
    });
    const effectiveFooterOccupiedHeightPx = stageMode === 'fullscreen'
        ? (measuredFooterHeightPx ?? fallbackFooterHeightPx)
        : 0;

    // Publish current Android player stage, HUD visibility, and footer occupied height to the shared subtitle layout contract.
    useEffect(() => {
        if (!isPresent) {
            useBottomDockStore.getState().setAndroidPlayerHud(null);
            return undefined;
        }
        useBottomDockStore.getState().setAndroidPlayerHud({
            stage: stageMode,
            hudVisible: hudVisible && !isFullscreenHudExiting,
            footerOccupiedHeightPx: effectiveFooterOccupiedHeightPx,
            safeTopPx: safeAreaInsets.top,
            safeBottomPx: safeAreaInsets.bottom,
            viewportHeightPx: viewport.height,
            isPhoneLandscape,
            isTablet: viewport.isTablet,
        });
        return () => {
            useBottomDockStore.getState().setAndroidPlayerHud(null);
        };
    }, [
        effectiveFooterOccupiedHeightPx,
        hudVisible,
        isFullscreenHudExiting,
        isPhoneLandscape,
        isPresent,
        safeAreaInsets.bottom,
        safeAreaInsets.top,
        stageMode,
        viewport.height,
        viewport.isTablet,
    ]);

    const dualLikes = useMemo(
        () => resolveAndroidDualLikeState(currentSong, isLocalLiked, onlineAccounts),
        [currentSong, isLocalLiked, onlineAccounts],
    );
    const handleAddCurrentToPlaylist = useCallback(() => {
        if (!currentSong || !canOpenPlaylistPickerFor(currentSong)) return;
        openAddSongsToPlaylist([currentSong]);
    }, [currentSong]);

    const likeState = buildPlayerLikeControlState({
        currentSong, dualLikes, isLiked, isLocalLiked, onToggleLike, onToggleCloudLike,
        onToggleLocalLike, onAddCurrentToPlaylist: handleAddCurrentToPlaylist, t,
    });
    const transport: PlayerTransportControlState = {
        loopMode, isPlaying, isQueueSheetOpen, onToggleLoop, onPrevTrack,
        onTogglePlay, onNextTrack, onOpenQueue: handleOpenQueueSheet,
    };
    const actions: PlayerActionBarState = {
        onOpenLattice, canSplitLandscape, isSplitLandscape, onToggleStageStyle: handleToggleStageStyle,
        isStylePickerOpen, onOpenStylePicker: handleOpenStylePicker,
        isQualityPickerOpen, onOpenQualityPicker: handleOpenQualityPicker,
        keepScreenOn, onToggleKeepScreenOn: handleToggleKeepScreenOn,
    };

    const sharedStageProps = {
        isDaylight,
        currentSongName: currentSong?.name ?? '',
        artistLabel,
        currentTime,
        safeDuration,
        onSeek,
        onBack,
        onOpenSettings,
        likeState,
        transport,
        actions,
    };
    const sharedSheetProps = {
        isDaylight,
        isCompactLandscape: isCompactLandscapeSheet,
        reduceMicroMotion,
    };

    return (
        <div
            className={`android-player-overlay pointer-events-none fixed inset-0 z-[75]${isDaylight ? ' is-daylight' : ''}${!isPresent ? ' android-player-exiting' : ''}`}
            data-testid="android-player-overlay"
            data-daylight={isDaylight ? 'true' : 'false'}
            data-exiting={!isPresent ? 'true' : undefined}
            inert={!isPresent || undefined}
        >
            {showFullscreenHud && (
                <FullscreenLyricsHud
                    {...sharedStageProps}
                    isTablet={viewport.isTablet}
                    isPhoneLandscape={isPhoneLandscape}
                    hudVisible={hudVisible}
                    isFullscreenHudExiting={isFullscreenHudExiting}
                    isFullscreenHudInteractive={!isFullscreenHudExiting}
                    headerArtwork={rawArtwork ? getSizedCoverUrl(rawArtwork, HEADER_ARTWORK_PX) : ''}
                    fullscreenHeaderRef={fullscreenHeaderRef}
                    fullscreenBackRef={fullscreenBackRef}
                    fullscreenSettingsRef={fullscreenSettingsRef}
                    fullscreenFooterRef={fullscreenFooterRef}
                />
            )}

            {isTabletop && (
                <TabletopStageHud
                    {...sharedStageProps}
                    isTablet={viewport.isTablet}
                    isCompactBottom={isCompactTabletopBottom}
                    headerArtwork={rawArtwork ? getSizedCoverUrl(rawArtwork, HEADER_ARTWORK_PX) : ''}
                />
            )}

            <SplitStageLeftPanel
                {...sharedStageProps}
                isSplitLandscape={isSplitLandscape}
                isBookAligned={isBookAlignedSplit}
                isCompactSplitHeight={isCompactSplitHeight}
                splitIdleHidden={splitIdleHidden}
                largeArtwork={rawArtwork ? getSizedCoverUrl(rawArtwork, LARGE_ARTWORK_PX) : ''}
                albumLabel={currentSong ? getSongAlbumLabel(currentSong) : ''}
                splitTopBarRef={splitTopBarRef}
                splitLikeRowRef={splitLikeRowRef}
                splitTransportRef={splitTransportRef}
                splitActionBarRef={splitActionBarRef}
            />

            <LyricStyleSheet
                {...sharedSheetProps}
                isOpen={isStylePickerOpen}
                onClose={handleCloseStylePicker}
                canSplitLandscape={canSplitLandscape}
                visualizerMode={visualizerMode}
                onVisualizerModeChange={onVisualizerModeChange}
                classicSplitFocusListEnabled={classicSplitFocusListEnabled}
                onToggleClassicSplitFocusList={handleToggleClassicSplitFocus}
                currentSong={currentSong}
                bgMode={bgMode}
                hasAiTheme={hasAiTheme}
                hasCustomTheme={hasCustomTheme}
                isGeneratingTheme={isGeneratingTheme}
                onSelectThemeMode={onSelectThemeMode}
                onGenerateTheme={onGenerateTheme}
                onOpenThemePark={onOpenThemePark}
                onOpenAiSettings={onOpenAiSettings}
            />

            <AudioQualitySheet
                {...sharedSheetProps}
                isOpen={isQualityPickerOpen}
                onClose={handleCloseQualityPicker}
                currentSong={currentSong}
                audioQuality={audioQuality}
                onAudioQualityChange={onAudioQualityChange}
            />

            <PlayQueueSheet
                {...sharedSheetProps}
                isOpen={isQueueSheetOpen}
                onClose={handleCloseQueueSheet}
                viewportHeight={viewport.height}
                currentSong={currentSong}
                playQueue={playQueue}
                onPlaySong={onPlaySong}
            />
        </div>
    );
};

export const AndroidPlayerOverlay = React.memo(AndroidPlayerOverlayInner);

export default AndroidPlayerOverlay;
