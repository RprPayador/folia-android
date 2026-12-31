import { useCallback, useEffect, useRef, useState, type FC } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import {
    Columns2,
    FolderHeart,
    Heart,
    LayoutGrid,
    ListMusic,
    ListPlus,
    Maximize2,
    Pause,
    Play,
    SkipBack,
    SkipForward,
    SlidersHorizontal,
    Sparkles,
    Sun,
} from 'lucide-react';
import type { SongResult } from '../../../types';
import { canOpenPlaylistPickerFor } from '../../../stores/useAddToPlaylistStore';
import { loopModeIcon, loopModeLabelName } from '../../shared/loopModeDisplay';
import {
    shouldReplaceCloudLikeWithAddToPlaylist,
    type AndroidDualLikeState,
} from '../androidLikeState';

// Composable like buttons, transport controls, and 3-form-factor bottom action bars for the Android player HUD.

export type LikeButtonLayout = 'full-width' | 'pill' | 'landscape-pill';
export type PlayerControlMode = 'phone-portrait' | 'phone-landscape' | 'tablet';

export interface PlayerLikeControlState {
    cloudDisabled: boolean;
    cloudDisabledReason: string | null;
    cloudLiked: boolean;
    cloudLikeLabel: string;
    cloudDisabledHint: string;
    cloudShortStatus: string;
    localDisabled: boolean;
    localLiked: boolean;
    localLikeLabel: string;
    replaceCloudWithPlaylistAction: boolean;
    canAddCurrentToPlaylist: boolean;
    addToPlaylistLabel: string;
    onCloudLikeClick: () => void;
    onLocalLikeClick: () => void;
    onAddCurrentToPlaylist: () => void;
}

/** Derives localized labels, disabled hints, and backward-compatible cloud/local like state for player controls. */
export const buildPlayerLikeControlState = ({
    currentSong,
    dualLikes,
    isLiked,
    isLocalLiked,
    onToggleLike,
    onToggleCloudLike,
    onToggleLocalLike,
    onAddCurrentToPlaylist,
    t,
}: {
    currentSong: SongResult | null;
    dualLikes: AndroidDualLikeState;
    isLiked: boolean;
    isLocalLiked: boolean;
    onToggleLike: () => void;
    onToggleCloudLike?: () => void;
    onToggleLocalLike?: () => void;
    onAddCurrentToPlaylist: () => void;
    t: TFunction;
}): PlayerLikeControlState => {
    const cloudLikeLabel = dualLikes.cloud.providerLabel
        ? t('android.likes.cloudLike', { provider: dualLikes.cloud.providerLabel })
        : t('android.likes.cloudLikeGeneric');
    let cloudDisabledHint = '';
    switch (dualLikes.cloud.disabledReason) {
        case 'signed-out':
            cloudDisabledHint = t('android.likes.cloudRequiresSignIn', {
                provider: dualLikes.cloud.providerLabel || t('android.likes.cloudLikeGeneric'),
            });
            break;
        case 'non-online':
            cloudDisabledHint = t('android.likes.cloudRequiresOnline');
            break;
        case 'unsupported':
            cloudDisabledHint = t('android.likes.cloudUnsupported');
            break;
        case 'stage':
            cloudDisabledHint = t('status.stageLikeUnavailable');
            break;
        case 'no-song':
        case null:
            cloudDisabledHint = '';
            break;
    }
    const cloudShortStatus = dualLikes.cloud.disabledReason === 'signed-out'
        ? t('android.likes.signedOutShort')
        : dualLikes.cloud.disabledReason === 'non-online'
            ? t('android.likes.nonOnlineShort')
            : '';

    return {
        cloudDisabled: dualLikes.cloud.disabled,
        cloudDisabledReason: dualLikes.cloud.disabledReason,
        // Preserve backward compatibility for callers that only supply `isLiked` without dual callbacks.
        cloudLiked: onToggleCloudLike
            ? dualLikes.cloud.liked
            : (dualLikes.cloud.disabled ? false : (dualLikes.cloud.liked || isLiked)),
        cloudLikeLabel,
        cloudDisabledHint,
        cloudShortStatus,
        localDisabled: dualLikes.local.disabled,
        localLiked: onToggleLocalLike ? dualLikes.local.liked : isLocalLiked,
        localLikeLabel: t('android.likes.localFavorite'),
        replaceCloudWithPlaylistAction: shouldReplaceCloudLikeWithAddToPlaylist(dualLikes.cloud),
        canAddCurrentToPlaylist: Boolean(currentSong && canOpenPlaylistPickerFor(currentSong)),
        addToPlaylistLabel: t('android.actions.addToPlaylist'),
        onCloudLikeClick: onToggleCloudLike ?? onToggleLike,
        onLocalLikeClick: onToggleLocalLike ?? onToggleLike,
        onAddCurrentToPlaylist,
    };
};

export interface PlayerTransportControlState {
    loopMode: 'off' | 'all' | 'one';
    isPlaying: boolean;
    isQueueSheetOpen: boolean;
    onToggleLoop: () => void;
    onPrevTrack: () => void;
    onTogglePlay: () => void;
    onNextTrack: () => void;
    onOpenQueue: () => void;
}

export interface PlayerActionBarState {
    onOpenLattice?: () => void;
    canSplitLandscape: boolean;
    isSplitLandscape: boolean;
    onToggleStageStyle: () => void;
    isStylePickerOpen: boolean;
    onOpenStylePicker: () => void;
    isQualityPickerOpen: boolean;
    onOpenQualityPicker: () => void;
    keepScreenOn: boolean;
    onToggleKeepScreenOn: () => void;
}

// Semantic surface classes shared across dark and daylight themes (defined in android.css).
const LIKE_DISABLED_CLASS = 'android-hud-tile is-disabled cursor-not-allowed';
const LIKE_NEUTRAL_CLASS = 'android-hud-tile active:scale-95';
const CLOUD_LIKED_CLASS = 'android-hud-tile is-liked-cloud active:scale-95';
const LOCAL_LIKED_CLASS = 'android-hud-tile is-liked-local active:scale-95';

const resolveLikeShapeClass = (layout: LikeButtonLayout): string => {
    if (layout === 'full-width') return 'w-full min-w-0 rounded-xl px-2.5 py-1 text-xs';
    if (layout === 'landscape-pill') return 'shrink-0 whitespace-nowrap rounded-xl px-2 text-[11px]';
    return 'shrink-0 rounded-full px-3.5 text-xs';
};

const resolveLikeGapClass = (layout: LikeButtonLayout): string => (
    layout === 'landscape-pill' ? 'gap-1' : 'gap-1.5'
);

interface LikeButtonProps {
    isActiveSurface: boolean;
    layout: LikeButtonLayout;
    likeState: PlayerLikeControlState;
}

export const CloudLikeButton: FC<LikeButtonProps> = ({ isActiveSurface, layout, likeState }) => {
    const isStackedStatus = layout === 'full-width' && Boolean(likeState.cloudShortStatus);
    return (
        <button
            type="button"
            onClick={likeState.onCloudLikeClick}
            disabled={likeState.cloudDisabled}
            data-testid={isActiveSurface ? 'android-cloud-like-btn' : undefined}
            data-like-scope="cloud"
            data-disabled-reason={likeState.cloudDisabledReason ?? ''}
            aria-pressed={likeState.cloudLiked}
            aria-label={likeState.cloudDisabledHint ? `${likeState.cloudLikeLabel} · ${likeState.cloudDisabledHint}` : likeState.cloudLikeLabel}
            title={likeState.cloudDisabledHint || likeState.cloudLikeLabel}
            className={`inline-flex min-h-[44px] items-center justify-center ${resolveLikeGapClass(layout)} border font-medium transition-colors ${resolveLikeShapeClass(layout)} ${
                likeState.cloudDisabled
                    ? LIKE_DISABLED_CLASS
                    : likeState.cloudLiked
                        ? CLOUD_LIKED_CLASS
                        : LIKE_NEUTRAL_CLASS
            }`}
        >
            <Heart size={15} fill={likeState.cloudLiked ? 'currentColor' : 'none'} className="shrink-0" />
            {isStackedStatus ? (
                <span className="flex min-w-0 flex-col items-start text-left leading-tight">
                    <span className="max-w-full truncate text-[11px] leading-tight">{likeState.cloudLikeLabel}</span>
                    <span className="max-w-full truncate text-[10px] leading-tight opacity-75">{likeState.cloudShortStatus}</span>
                </span>
            ) : (
                <>
                    <span className={layout === 'landscape-pill' ? 'whitespace-nowrap' : 'truncate'}>{likeState.cloudLikeLabel}</span>
                    {likeState.cloudShortStatus && layout !== 'landscape-pill' && (
                        <span className="min-w-0 truncate text-[10px] opacity-75">· {likeState.cloudShortStatus}</span>
                    )}
                </>
            )}
        </button>
    );
};

export const LocalLikeButton: FC<LikeButtonProps> = ({ isActiveSurface, layout, likeState }) => (
    <button
        type="button"
        onClick={likeState.onLocalLikeClick}
        disabled={likeState.localDisabled}
        data-testid={isActiveSurface ? 'android-local-like-btn' : undefined}
        data-like-scope="local"
        aria-pressed={likeState.localLiked}
        aria-label={likeState.localLikeLabel}
        title={likeState.localLikeLabel}
        className={`inline-flex min-h-[44px] items-center justify-center ${resolveLikeGapClass(layout)} border font-medium transition-colors ${resolveLikeShapeClass(layout)} ${
            likeState.localDisabled
                ? LIKE_DISABLED_CLASS
                : likeState.localLiked
                    ? LOCAL_LIKED_CLASS
                    : LIKE_NEUTRAL_CLASS
        }`}
    >
        <FolderHeart size={15} className="shrink-0" />
        <span className={layout === 'landscape-pill' ? 'whitespace-nowrap' : 'truncate'}>{likeState.localLikeLabel}</span>
    </button>
);

export const AddToPlaylistButton: FC<LikeButtonProps> = ({ isActiveSurface, layout, likeState }) => (
    <button
        type="button"
        onClick={likeState.onAddCurrentToPlaylist}
        disabled={!likeState.canAddCurrentToPlaylist}
        data-testid={isActiveSurface ? 'android-add-to-playlist-btn' : undefined}
        aria-label={likeState.addToPlaylistLabel}
        title={likeState.addToPlaylistLabel}
        className={`inline-flex min-h-[44px] items-center justify-center ${resolveLikeGapClass(layout)} border font-medium transition-colors ${resolveLikeShapeClass(layout)} ${
            !likeState.canAddCurrentToPlaylist
                ? LIKE_DISABLED_CLASS
                : LIKE_NEUTRAL_CLASS
        }`}
    >
        <ListPlus size={15} className="shrink-0" />
        <span className={layout === 'landscape-pill' ? 'whitespace-nowrap' : 'truncate'}>{likeState.addToPlaylistLabel}</span>
    </button>
);

export const PrimarySaveButton: FC<LikeButtonProps> = ({ isActiveSurface, layout, likeState }) => {
    if (likeState.replaceCloudWithPlaylistAction) {
        return likeState.canAddCurrentToPlaylist
            ? <AddToPlaylistButton isActiveSurface={isActiveSurface} layout={layout} likeState={likeState} />
            : null;
    }
    return <CloudLikeButton isActiveSurface={isActiveSurface} layout={layout} likeState={likeState} />;
};

export interface PlayerDualLikeRowProps {
    mode: 'phone-portrait' | 'tablet';
    isActiveSurface: boolean;
    likeState: PlayerLikeControlState;
}

export const PlayerDualLikeRow: FC<PlayerDualLikeRowProps> = ({ mode, isActiveSurface, likeState }) => {
    const buttonLayout: LikeButtonLayout = mode === 'phone-portrait' ? 'full-width' : 'pill';
    const hasPrimaryButton = !likeState.replaceCloudWithPlaylistAction || likeState.canAddCurrentToPlaylist;
    return (
        <div
            data-testid={isActiveSurface ? 'android-dual-like-row' : undefined}
            className={
                mode === 'phone-portrait'
                    ? (hasPrimaryButton ? 'grid w-full grid-cols-2 gap-2' : 'grid w-full grid-cols-1 gap-2')
                    : 'flex w-full flex-wrap items-center justify-center gap-2'
            }
        >
            <PrimarySaveButton isActiveSurface={isActiveSurface} layout={buttonLayout} likeState={likeState} />
            <LocalLikeButton isActiveSurface={isActiveSurface} layout={buttonLayout} likeState={likeState} />
        </div>
    );
};

export interface PlayerTransportRowProps {
    mode: PlayerControlMode;
    isActiveSurface: boolean;
    transport: PlayerTransportControlState;
}

export const PlayerTransportRow: FC<PlayerTransportRowProps> = ({ mode, isActiveSurface, transport }) => {
    const { t } = useTranslation();
    const isTabletMode = mode === 'tablet';
    const isCompactLandscape = mode === 'phone-landscape';
    const skipButtonClass = isCompactLandscape
        ? 'android-hud-transport-btn flex h-11 w-11 items-center justify-center rounded-full transition-transform active:scale-90'
        : 'android-hud-transport-btn flex h-14 w-14 items-center justify-center rounded-full transition-transform active:scale-90';
    const playButtonClass = isTabletMode
        ? 'h-[60px] w-[60px]'
        : isCompactLandscape
            ? 'h-[54px] w-[54px]'
            : 'h-16 w-16';
    const playSurfaceClass = isTabletMode ? 'android-hud-play-btn is-tablet' : 'android-hud-play-btn';
    const skipIconSize = isTabletMode ? 26 : isCompactLandscape ? 21 : 25;
    const playIconSize = isTabletMode ? 25 : isCompactLandscape ? 24 : 26;

    const LoopIcon = loopModeIcon(transport.loopMode);
    const loopLabel = t(`player.${loopModeLabelName(transport.loopMode)}`);

    return (
        <div className={isCompactLandscape ? 'flex shrink-0 items-center gap-1' : 'flex w-full items-center justify-between gap-2'}>
            <button
                type="button"
                onClick={transport.onToggleLoop}
                aria-label={loopLabel}
                aria-pressed={transport.loopMode !== 'off'}
                title={loopLabel}
                className={`android-touch-target android-hud-transport-btn${transport.loopMode === 'off' ? ' is-muted' : ''} flex items-center justify-center rounded-full transition-colors active:scale-90`}
            >
                <LoopIcon size={21} />
            </button>

            <button
                type="button"
                onClick={transport.onPrevTrack}
                aria-label={t('android.actions.previous')}
                className={skipButtonClass}
            >
                <SkipBack size={skipIconSize} fill="currentColor" />
            </button>

            <button
                type="button"
                onClick={transport.onTogglePlay}
                data-testid={isActiveSurface ? 'android-player-toggle-play' : undefined}
                aria-label={transport.isPlaying ? t('player.pause') : t('player.play')}
                className={`flex items-center justify-center rounded-full transition-transform active:scale-95 ${playSurfaceClass} ${playButtonClass}`}
            >
                {transport.isPlaying
                    ? <Pause size={playIconSize} fill="currentColor" />
                    : <Play size={playIconSize} fill="currentColor" className="translate-x-0.5" />}
            </button>

            <button
                type="button"
                onClick={transport.onNextTrack}
                aria-label={t('android.actions.next')}
                className={skipButtonClass}
            >
                <SkipForward size={skipIconSize} fill="currentColor" />
            </button>

            <button
                type="button"
                onClick={transport.onOpenQueue}
                data-testid={isActiveSurface ? 'android-queue-btn' : undefined}
                aria-label={t('android.actions.queue')}
                aria-haspopup="dialog"
                aria-expanded={transport.isQueueSheetOpen}
                className={`android-touch-target android-hud-transport-btn${transport.isQueueSheetOpen ? '' : ' is-subtle'} flex items-center justify-center rounded-full transition-colors active:scale-90`}
            >
                <ListMusic size={21} />
            </button>
        </div>
    );
};

const STRIP_OVERFLOW_TOLERANCE_PX = 1;

interface PhoneLandscapeActionStripProps {
    isActiveSurface: boolean;
    likeState: PlayerLikeControlState;
    actions: PlayerActionBarState;
}

/** Scrollable phone-landscape action strip that tracks left/right overflow edges for dynamic edge masks. */
const PhoneLandscapeActionStrip: FC<PhoneLandscapeActionStripProps> = ({
    isActiveSurface,
    likeState,
    actions,
}) => {
    const { t } = useTranslation();
    const stripRef = useRef<HTMLDivElement>(null);
    const [overflowEdges, setOverflowEdges] = useState<{ left: boolean; right: boolean }>({
        left: false,
        right: false,
    });

    const syncOverflowEdges = useCallback(() => {
        const el = stripRef.current;
        if (!el) return;
        const maxScrollLeft = Math.max(0, el.scrollWidth - el.clientWidth);
        const hasOverflow = maxScrollLeft > STRIP_OVERFLOW_TOLERANCE_PX;
        const nextLeft = hasOverflow && el.scrollLeft > STRIP_OVERFLOW_TOLERANCE_PX;
        const nextRight = hasOverflow && el.scrollLeft < maxScrollLeft - STRIP_OVERFLOW_TOLERANCE_PX;
        setOverflowEdges(prev => (
            prev.left === nextLeft && prev.right === nextRight
                ? prev
                : { left: nextLeft, right: nextRight }
        ));
    }, []);

    useEffect(() => {
        const el = stripRef.current;
        if (!el) return undefined;
        syncOverflowEdges();
        el.addEventListener('scroll', syncOverflowEdges, { passive: true });

        let observer: ResizeObserver | null = null;
        if (typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(syncOverflowEdges);
            observer.observe(el);
        } else {
            window.addEventListener('resize', syncOverflowEdges, { passive: true });
        }

        return () => {
            el.removeEventListener('scroll', syncOverflowEdges);
            if (observer) {
                observer.disconnect();
            } else {
                window.removeEventListener('resize', syncOverflowEdges);
            }
        };
    }, [
        syncOverflowEdges,
        actions.onOpenLattice,
        likeState.replaceCloudWithPlaylistAction,
        likeState.canAddCurrentToPlaylist,
        likeState.cloudLikeLabel,
    ]);

    const pillBase = 'inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl border px-2 text-[11px] font-medium transition-colors active:scale-95';
    const pillNeutral = 'android-hud-tile';
    const pillActive = 'android-hud-tile is-warning-active';
    const edgeClasses = `${overflowEdges.left ? ' has-overflow-left' : ''}${overflowEdges.right ? ' has-overflow-right' : ''}`;

    return (
        <div
            ref={stripRef}
            data-testid={isActiveSurface ? 'android-player-bottom-actions' : undefined}
            className={`android-landscape-actions-strip${edgeClasses} flex min-w-0 flex-1 items-center gap-1 overflow-x-auto`}
        >
            <PrimarySaveButton isActiveSurface={isActiveSurface} layout="landscape-pill" likeState={likeState} />
            <LocalLikeButton isActiveSurface={isActiveSurface} layout="landscape-pill" likeState={likeState} />
            {actions.onOpenLattice && (
                <button
                    type="button"
                    onClick={actions.onOpenLattice}
                    data-testid={isActiveSurface ? 'android-player-lattice-btn' : undefined}
                    className={`${pillBase} ${pillNeutral}`}
                >
                    <LayoutGrid size={15} className="shrink-0" />
                    <span>{t('home.lattice')}</span>
                </button>
            )}
            <button
                type="button"
                onClick={actions.onOpenStylePicker}
                data-testid={isActiveSurface ? 'android-lyric-style-btn' : undefined}
                aria-haspopup="dialog"
                aria-expanded={actions.isStylePickerOpen}
                className={`${pillBase} ${pillNeutral}`}
            >
                <Sparkles size={15} className="shrink-0" />
                <span>{t('android.actions.lyricStyle')}</span>
            </button>
            <button
                type="button"
                onClick={actions.onOpenQualityPicker}
                data-testid={isActiveSurface ? 'android-quality-btn' : undefined}
                aria-haspopup="dialog"
                aria-expanded={actions.isQualityPickerOpen}
                className={`${pillBase} ${pillNeutral}`}
            >
                <SlidersHorizontal size={15} className="shrink-0" />
                <span>{t('android.actions.quality')}</span>
            </button>
            <button
                type="button"
                onClick={actions.onToggleKeepScreenOn}
                data-testid={isActiveSurface ? 'android-keep-screen-on-btn' : undefined}
                aria-pressed={actions.keepScreenOn}
                className={`${pillBase} ${actions.keepScreenOn ? pillActive : pillNeutral}`}
            >
                <Sun size={15} className="shrink-0" />
                <span>{t('android.actions.keepScreenOn')}</span>
            </button>
        </div>
    );
};

export interface PlayerActionBarProps {
    mode: PlayerControlMode;
    isActiveSurface: boolean;
    likeState: PlayerLikeControlState;
    actions: PlayerActionBarState;
}

export const PlayerActionBar: FC<PlayerActionBarProps> = ({ mode, isActiveSurface, likeState, actions }) => {
    const { t } = useTranslation();

    if (mode === 'phone-portrait') {
        const dockItemBase = 'flex min-h-[48px] min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-1 py-1.5 text-[10.5px] font-medium leading-[1.15] transition-colors active:scale-95';
        const dockItemNeutral = 'android-dock-item';
        const dockItemActive = 'android-dock-item is-active';
        const dockLabelClass = 'w-full break-words line-clamp-2 text-center';
        return (
            <div
                data-testid={isActiveSurface ? 'android-player-bottom-actions' : undefined}
                className="android-utility-dock grid w-full grid-flow-col auto-cols-fr items-stretch gap-1"
            >
                {actions.onOpenLattice && (
                    <button
                        type="button"
                        onClick={actions.onOpenLattice}
                        data-testid={isActiveSurface ? 'android-player-lattice-btn' : undefined}
                        className={`${dockItemBase} ${dockItemNeutral}`}
                    >
                        <LayoutGrid size={18} className="shrink-0" />
                        <span className={dockLabelClass}>{t('home.lattice')}</span>
                    </button>
                )}

                <button
                    type="button"
                    onClick={actions.onOpenStylePicker}
                    data-testid={isActiveSurface ? 'android-lyric-style-btn' : undefined}
                    aria-haspopup="dialog"
                    aria-expanded={actions.isStylePickerOpen}
                    className={`${dockItemBase} ${dockItemNeutral}`}
                >
                    <Sparkles size={18} className="shrink-0" />
                    <span className={dockLabelClass}>{t('android.actions.lyricStyle')}</span>
                </button>

                <button
                    type="button"
                    onClick={actions.onOpenQualityPicker}
                    data-testid={isActiveSurface ? 'android-quality-btn' : undefined}
                    aria-haspopup="dialog"
                    aria-expanded={actions.isQualityPickerOpen}
                    className={`${dockItemBase} ${dockItemNeutral}`}
                >
                    <SlidersHorizontal size={18} className="shrink-0" />
                    <span className={dockLabelClass}>{t('android.actions.quality')}</span>
                </button>

                <button
                    type="button"
                    onClick={actions.onToggleKeepScreenOn}
                    data-testid={isActiveSurface ? 'android-keep-screen-on-btn' : undefined}
                    aria-pressed={actions.keepScreenOn}
                    className={`${dockItemBase} ${actions.keepScreenOn ? dockItemActive : dockItemNeutral}`}
                >
                    <Sun size={18} className="shrink-0" />
                    <span className={dockLabelClass}>{t('android.actions.keepScreenOn')}</span>
                </button>
            </div>
        );
    }

    if (mode === 'phone-landscape') {
        return (
            <PhoneLandscapeActionStrip
                isActiveSurface={isActiveSurface}
                likeState={likeState}
                actions={actions}
            />
        );
    }

    // Tablet fullscreen and tablet split-stage use a single-row equal-width frameless transparent dock (1A).
    const dockItemBase = 'flex min-h-[48px] min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-1 py-1.5 text-[10.5px] font-medium leading-tight transition-colors active:scale-95';
    const dockItemNeutral = 'android-dock-item';
    const dockItemActive = 'android-dock-item is-active';
    const stageToggleLabel = actions.isSplitLandscape ? t('android.actions.fullscreenLyrics') : t('android.actions.splitStage');

    return (
        /* 主人已定稿 1A，禁止改版：无底框透明图文工具栏 */
        <div
            data-testid={isActiveSurface ? 'android-player-bottom-actions' : undefined}
            className="android-utility-dock grid w-full grid-flow-col auto-cols-fr items-center gap-1 rounded-2xl p-1"
        >
            {actions.onOpenLattice && (
                <button
                    type="button"
                    onClick={actions.onOpenLattice}
                    data-testid={isActiveSurface ? 'android-player-lattice-btn' : undefined}
                    title={t('home.lattice')}
                    aria-label={t('home.lattice')}
                    className={`${dockItemBase} ${dockItemNeutral}`}
                >
                    <LayoutGrid size={16} className="shrink-0" />
                    <span className="w-full truncate text-center">{t('home.lattice')}</span>
                </button>
            )}

            {actions.canSplitLandscape && (
                <button
                    type="button"
                    onClick={actions.onToggleStageStyle}
                    data-testid={isActiveSurface ? 'android-stage-mode-toggle' : undefined}
                    title={stageToggleLabel}
                    aria-label={stageToggleLabel}
                    className={`${dockItemBase} ${dockItemNeutral}`}
                >
                    {actions.isSplitLandscape ? <Maximize2 size={16} className="shrink-0" /> : <Columns2 size={16} className="shrink-0" />}
                    <span className="w-full truncate text-center">{stageToggleLabel}</span>
                </button>
            )}

            <button
                type="button"
                onClick={actions.onOpenStylePicker}
                data-testid={isActiveSurface ? 'android-lyric-style-btn' : undefined}
                title={t('android.actions.lyricStyle')}
                aria-label={t('android.actions.lyricStyle')}
                aria-haspopup="dialog"
                aria-expanded={actions.isStylePickerOpen}
                className={`${dockItemBase} ${dockItemNeutral}`}
            >
                <Sparkles size={16} className="shrink-0" />
                <span className="w-full truncate text-center">{t('android.actions.lyricStyle')}</span>
            </button>

            <button
                type="button"
                onClick={actions.onOpenQualityPicker}
                data-testid={isActiveSurface ? 'android-quality-btn' : undefined}
                title={t('android.actions.quality')}
                aria-label={t('android.actions.quality')}
                aria-haspopup="dialog"
                aria-expanded={actions.isQualityPickerOpen}
                className={`${dockItemBase} ${dockItemNeutral}`}
            >
                <SlidersHorizontal size={16} className="shrink-0" />
                <span className="w-full truncate text-center">{t('android.actions.quality')}</span>
            </button>

            <button
                type="button"
                onClick={actions.onToggleKeepScreenOn}
                data-testid={isActiveSurface ? 'android-keep-screen-on-btn' : undefined}
                aria-pressed={actions.keepScreenOn}
                title={t('android.actions.keepScreenOn')}
                aria-label={t('android.actions.keepScreenOn')}
                className={`${dockItemBase} ${actions.keepScreenOn ? dockItemActive : dockItemNeutral}`}
            >
                <Sun size={16} className="shrink-0" />
                <span className="w-full truncate text-center">{t('android.actions.keepScreenOn')}</span>
            </button>
        </div>
    );
};
