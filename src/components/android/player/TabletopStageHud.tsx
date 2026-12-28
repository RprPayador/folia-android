import type { FC } from 'react';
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

// Tabletop posture HUD: upper-half safe-area back/settings chrome and lower-half fixed control deck below the horizontal hinge.

export interface TabletopStageHudProps {
    isDaylight: boolean;
    isTablet: boolean;
    isCompactBottom: boolean;
    headerArtwork: string;
    currentSongName: string;
    artistLabel: string;
    currentTime: MotionValue<number>;
    safeDuration: number;
    onSeek: (timeSec: number) => void;
    onBack: () => void;
    onOpenSettings?: () => void;
    likeState: PlayerLikeControlState;
    transport: PlayerTransportControlState;
    actions: PlayerActionBarState;
}

export const TabletopStageHud: FC<TabletopStageHudProps> = ({
    isDaylight,
    isTablet,
    isCompactBottom,
    headerArtwork,
    currentSongName,
    artistLabel,
    currentTime,
    safeDuration,
    onSeek,
    onBack,
    onOpenSettings,
    likeState,
    transport,
    actions,
}) => {
    const { t } = useTranslation();
    const controlMode = isTablet ? 'tablet' : 'phone-portrait';
    const seekLabel = t('android.actions.seekProgress');

    return (
        <>
            <header
                data-testid="android-tabletop-header"
                className={`android-surface-tokens${isDaylight ? ' is-daylight' : ''} pointer-events-none fixed inset-x-0 top-0 z-10 flex items-center justify-between gap-3`}
                style={{
                    paddingTop: 'calc(var(--folia-safe-top) + 12px)',
                    paddingLeft: 'calc(var(--folia-safe-left) + 14px)',
                    paddingRight: 'calc(var(--folia-safe-right) + 14px)',
                }}
            >
                <button
                    type="button"
                    onClick={onBack}
                    data-testid="android-player-back"
                    aria-label={t('android.actions.backToLibrary')}
                    className="android-touch-target android-glass-chrome pointer-events-auto inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-colors active:scale-95"
                >
                    <ChevronLeft size={22} />
                </button>

                {onOpenSettings && (
                    <button
                        type="button"
                        onClick={onOpenSettings}
                        aria-label={t('android.actions.settings')}
                        className="android-touch-target android-glass-chrome pointer-events-auto flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-colors active:scale-95"
                    >
                        <Settings size={20} />
                    </button>
                )}
            </header>

            <footer
                data-testid="android-tabletop-controls"
                className={`android-surface-tokens android-tabletop-controls android-player-controls-surface android-hud-scrim-bottom android-scroll${isDaylight ? ' is-daylight' : ''} pointer-events-auto fixed inset-x-0 bottom-0 z-10 flex flex-col justify-start overflow-y-auto`}
                style={{
                    top: 'var(--android-player-fold-bottom, var(--android-fold-bottom, 50%))',
                    paddingTop: isCompactBottom ? '10px' : '16px',
                    paddingBottom: isCompactBottom
                        ? 'calc(var(--folia-safe-bottom) + 10px)'
                        : 'calc(var(--folia-safe-bottom) + 14px)',
                    paddingLeft: isTablet
                        ? 'calc(var(--folia-safe-left) + 28px)'
                        : 'calc(var(--folia-safe-left) + 16px)',
                    paddingRight: isTablet
                        ? 'calc(var(--folia-safe-right) + 28px)'
                        : 'calc(var(--folia-safe-right) + 16px)',
                }}
            >
                <div className={`mx-auto my-auto flex w-full max-w-[680px] flex-col ${isCompactBottom ? 'gap-1.5' : 'gap-3'}`}>
                    <div className="flex min-w-0 items-center gap-3">
                        <div className={`android-cover-frame shrink-0 overflow-hidden rounded-xl border ${isCompactBottom ? 'h-10 w-10' : 'h-11 w-11'}`}>
                            {headerArtwork ? (
                                <img src={headerArtwork} alt="" decoding="async" className="h-full w-full object-cover" />
                            ) : (
                                <div className="flex h-full w-full items-center justify-center opacity-50">
                                    <Disc3 size={20} />
                                </div>
                            )}
                        </div>
                        <div className="min-w-0 flex-1">
                            <h2 className="android-split-readable-text truncate text-base font-semibold leading-snug tracking-tight">
                                {currentSongName || 'Folia'}
                            </h2>
                            <p className="android-player-subtitle android-split-readable-text truncate text-xs leading-snug">
                                {artistLabel}
                            </p>
                        </div>
                    </div>

                    <PlayerDualLikeRow mode={controlMode} isActiveSurface={true} likeState={likeState} />

                    <div className={`mx-auto w-full max-w-[540px] ${isCompactBottom ? 'space-y-1' : 'space-y-1.5'}`}>
                        <AndroidScrubber
                            currentTime={currentTime}
                            safeDuration={safeDuration}
                            onSeek={onSeek}
                            seekLabel={seekLabel}
                            compact={isCompactBottom}
                            isDaylight={isDaylight}
                        />
                        <PlayerTransportRow mode={controlMode} isActiveSurface={true} transport={transport} />
                    </div>

                    <div className={isCompactBottom ? '' : 'pt-0.5'}>
                        <PlayerActionBar mode={controlMode} isActiveSurface={true} likeState={likeState} actions={actions} />
                    </div>
                </div>
            </footer>
        </>
    );
};
