import type { CSSProperties, FC, RefObject } from 'react';
import type { MotionValue } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, Disc3, Settings } from 'lucide-react';
import { AndroidScrubber } from './AndroidScrubber';
import {
    PlayerActionBar,
    PlayerDualLikeRow,
    PlayerTransportRow,
    type PlayerActionBarState,
    type PlayerLikeControlState,
    type PlayerTransportControlState,
} from './PlayerControlPrimitives';

// Always-mounted 42% left Split Stage panel for tablet landscape with compositor slide transitions and ref forwarding.

export interface SplitStageLeftPanelProps {
    isSplitLandscape: boolean;
    isBookAligned?: boolean;
    isCompactSplitHeight: boolean;
    splitIdleHidden: boolean;
    isDaylight: boolean;
    largeArtwork: string;
    currentSongName: string;
    artistLabel: string;
    albumLabel: string;
    currentTime: MotionValue<number>;
    safeDuration: number;
    onSeek: (timeSec: number) => void;
    onBack: () => void;
    onOpenSettings?: () => void;
    likeState: PlayerLikeControlState;
    transport: PlayerTransportControlState;
    actions: PlayerActionBarState;
    splitTopBarRef: RefObject<HTMLDivElement | null>;
    splitLikeRowRef: RefObject<HTMLDivElement | null>;
    splitTransportRef: RefObject<HTMLDivElement | null>;
    splitActionBarRef: RefObject<HTMLDivElement | null>;
}

export const SplitStageLeftPanel: FC<SplitStageLeftPanelProps> = ({
    isSplitLandscape,
    isBookAligned = false,
    isCompactSplitHeight,
    splitIdleHidden,
    isDaylight,
    largeArtwork,
    currentSongName,
    artistLabel,
    albumLabel,
    currentTime,
    safeDuration,
    onSeek,
    onBack,
    onOpenSettings,
    likeState,
    transport,
    actions,
    splitTopBarRef,
    splitLikeRowRef,
    splitTransportRef,
    splitActionBarRef,
}) => {
    const { t } = useTranslation();

    const panelStyle: CSSProperties & { '--folia-split-stage-left-width'?: string } = {
        width: 'var(--folia-split-stage-left-width, 42%)',
        paddingTop: isCompactSplitHeight
            ? 'calc(var(--folia-safe-top) + 8px)'
            : 'calc(var(--folia-safe-top) + 14px)',
        paddingBottom: isCompactSplitHeight
            ? 'calc(var(--folia-safe-bottom) + 10px)'
            : 'calc(var(--folia-safe-bottom) + 16px)',
        paddingLeft: 'calc(var(--folia-safe-left) + 24px)',
    };
    if (isBookAligned) {
        panelStyle['--folia-split-stage-left-width'] = 'var(--android-player-fold-left, var(--android-fold-left))';
    }

    const idleControlClass = splitIdleHidden
        ? 'android-split-idle-control is-idle-hidden'
        : 'android-split-idle-control';
    const idleControlProps = {
        'data-idle-hidden': splitIdleHidden ? 'true' : 'false',
        inert: splitIdleHidden,
        'aria-hidden': splitIdleHidden ? (true as const) : undefined,
    };

    return (
        <aside
            data-testid="android-split-stage-left"
            data-compact-split={isCompactSplitHeight ? 'true' : 'false'}
            data-split-idle={splitIdleHidden ? 'true' : 'false'}
            data-fold-aligned={isBookAligned ? 'book' : undefined}
            inert={!isSplitLandscape}
            aria-hidden={!isSplitLandscape ? true : undefined}
            className={`android-surface-tokens android-split-panel android-player-controls-surface${isDaylight ? ' is-daylight' : ''} fixed inset-y-0 left-0 z-10 flex flex-col overflow-hidden px-7 ${isSplitLandscape ? 'is-on' : ''}`}
            style={panelStyle}
        >
            <div
                ref={splitTopBarRef}
                data-testid="android-split-top-bar"
                {...idleControlProps}
                className={`${idleControlClass} pointer-events-auto relative z-20 flex shrink-0 items-center justify-between gap-2`}
            >
                <button
                    type="button"
                    onClick={onBack}
                    data-testid={isSplitLandscape ? 'android-player-back' : undefined}
                    className="android-glass-chrome inline-flex min-h-[44px] min-w-[44px] items-center gap-1 rounded-full px-3 text-[13px] font-medium transition-colors active:scale-95"
                >
                    <ChevronLeft size={18} />
                    <span>{t('android.actions.backToLibrary')}</span>
                </button>
                {onOpenSettings && (
                    <button
                        type="button"
                        onClick={onOpenSettings}
                        aria-label={t('android.actions.settings')}
                        className="android-glass-chrome flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-colors active:scale-95"
                    >
                        <Settings size={18} />
                    </button>
                )}
            </div>

            {/* 统一安全居中垂直韵律栈：无论是否紧凑态均启用 overflow-y-auto + 外层 justify-start / 内层 my-auto，并按安全区约束封面尺寸上限，防止溢出压盖 z-20 顶栏。 */}
            <div
                className={`android-scroll relative z-10 flex min-h-0 flex-1 flex-col items-center justify-start overflow-y-auto ${
                    isCompactSplitHeight ? 'py-1.5' : 'py-2'
                }`}
            >
                <div className="my-auto flex w-full flex-col items-center">
                    <div
                        className={
                            isCompactSplitHeight
                                ? 'relative aspect-square shrink-0 w-[min(clamp(136px,22vw,240px),32vh,max(120px,calc(100dvh-var(--folia-safe-top)-var(--folia-safe-bottom)-360px)))] max-w-full'
                                : 'relative aspect-square shrink-0 w-[min(clamp(280px,34vw,400px),41vh,max(160px,calc(100dvh-var(--folia-safe-top)-var(--folia-safe-bottom)-420px)))] max-w-full'
                        }
                    >
                        <div className="android-cover-frame relative h-full w-full overflow-hidden rounded-[26px] border">
                            {largeArtwork ? (
                                <img
                                    src={largeArtwork}
                                    alt={currentSongName}
                                    decoding="async"
                                    className="h-full w-full object-cover"
                                />
                            ) : (
                                <div className="flex h-full w-full items-center justify-center opacity-35">
                                    <Disc3 size={64} />
                                </div>
                            )}
                        </div>
                    </div>

                    <div className={`${isCompactSplitHeight ? 'mt-2' : 'mt-4'} w-full max-w-[420px] text-center`}>
                        <h2 className="android-split-readable-text truncate text-xl font-bold tracking-tight sm:text-2xl">
                            {currentSongName || 'Folia'}
                        </h2>
                        <p className="android-player-subtitle android-split-readable-text mt-1 truncate text-sm sm:text-[15px]">
                            {artistLabel}{albumLabel ? ` · ${albumLabel}` : ''}
                        </p>
                    </div>

                    <div
                        ref={splitLikeRowRef}
                        data-testid="android-split-like-row"
                        {...idleControlProps}
                        className={`${idleControlClass} ${isCompactSplitHeight ? 'mt-2' : 'mt-3'} pointer-events-auto w-full max-w-[420px]`}
                    >
                        <PlayerDualLikeRow mode="tablet" isActiveSurface={isSplitLandscape} likeState={likeState} />
                    </div>

                    <div
                        ref={splitTransportRef}
                        data-testid="android-split-transport"
                        {...idleControlProps}
                        className={`${idleControlClass} ${isCompactSplitHeight ? 'mt-2 space-y-1.5' : 'mt-4 space-y-2'} pointer-events-auto w-full max-w-[420px]`}
                    >
                        <AndroidScrubber
                            currentTime={currentTime}
                            safeDuration={safeDuration}
                            onSeek={onSeek}
                            seekLabel={t('android.actions.seekProgress')}
                            compact={isCompactSplitHeight}
                            isDaylight={isDaylight}
                        />
                        <PlayerTransportRow mode="tablet" isActiveSurface={isSplitLandscape} transport={transport} />
                    </div>

                    <div
                        ref={splitActionBarRef}
                        data-testid="android-split-action-bar"
                        {...idleControlProps}
                        className={`${idleControlClass} pointer-events-auto ${isCompactSplitHeight ? 'mt-2' : 'mt-4'} w-full max-w-[496px]`}
                    >
                        <PlayerActionBar mode="tablet" isActiveSurface={isSplitLandscape} likeState={likeState} actions={actions} />
                    </div>
                </div>
            </div>
        </aside>
    );
};
