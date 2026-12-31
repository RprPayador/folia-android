import type { FC, RefObject } from 'react';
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
import { hudFade, resolveFullscreenTrackInfoLayout } from './playerUtils';

// Fullscreen lyrics HUD header and footer with 220ms exit-window inert isolation and focus-target ref forwarding.

export interface FullscreenLyricsHudProps {
    isDaylight: boolean;
    isTablet: boolean;
    isPhoneLandscape: boolean;
    hudVisible: boolean;
    isFullscreenHudExiting: boolean;
    isFullscreenHudInteractive: boolean;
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
    fullscreenHeaderRef: RefObject<HTMLElement | null>;
    fullscreenBackRef: RefObject<HTMLButtonElement | null>;
    fullscreenSettingsRef: RefObject<HTMLButtonElement | null>;
    fullscreenFooterRef: RefObject<HTMLElement | null>;
}

export const FullscreenLyricsHud: FC<FullscreenLyricsHudProps> = ({
    isDaylight,
    isTablet,
    isPhoneLandscape,
    hudVisible,
    isFullscreenHudExiting,
    isFullscreenHudInteractive,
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
    fullscreenHeaderRef,
    fullscreenBackRef,
    fullscreenSettingsRef,
    fullscreenFooterRef,
}) => {
    const { t } = useTranslation();
    const trackInfoLayout = resolveFullscreenTrackInfoLayout({
        isTablet,
        isPhoneLandscape,
        hudVisible,
    });
    const seekLabel = t('android.actions.seekProgress');

    return (
        <>
            <header
                ref={fullscreenHeaderRef}
                data-testid="android-player-header"
                data-hud-exiting={isFullscreenHudExiting ? 'true' : 'false'}
                inert={isFullscreenHudExiting || undefined}
                aria-hidden={isFullscreenHudExiting || undefined}
                className={`android-surface-tokens android-fullscreen-hud android-player-controls-surface${isDaylight ? ' is-daylight' : ''} ${
                    isFullscreenHudExiting ? 'android-hud-out' : 'android-hud-in'
                } pointer-events-none fixed inset-x-0 top-0 z-10 flex items-center gap-3 ${
                    isPhoneLandscape ? 'pb-1' : 'pb-5'
                }`}
                style={{
                    paddingTop: isPhoneLandscape
                        ? 'calc(var(--folia-safe-top) + 4px)'
                        : 'calc(var(--folia-safe-top) + 12px)',
                    paddingLeft: 'calc(var(--folia-safe-left) + 14px)',
                    paddingRight: 'calc(var(--folia-safe-right) + 14px)',
                }}
            >
                <div
                    aria-hidden="true"
                    className={`android-hud-scrim-top pointer-events-none fixed inset-x-0 top-0 transition-opacity duration-300 ${
                        isPhoneLandscape ? 'h-20' : 'h-32'
                    } ${hudVisible ? 'opacity-100' : 'opacity-0'}`}
                />
                <button
                    ref={fullscreenBackRef}
                    type="button"
                    onClick={onBack}
                    data-testid={isFullscreenHudInteractive ? 'android-player-back' : undefined}
                    aria-label={t('android.actions.backToLibrary')}
                    inert={!hudVisible || isFullscreenHudExiting}
                    aria-hidden={!hudVisible || isFullscreenHudExiting || undefined}
                    className={`android-touch-target android-hud-pill-btn relative z-10 inline-flex shrink-0 items-center justify-center rounded-full transition-opacity duration-300 active:scale-95 ${
                        isFullscreenHudExiting ? 'pointer-events-none' : hudFade(hudVisible)
                    }`}
                >
                    <ChevronLeft size={22} />
                </button>

                {/* 左上角当前曲目信息：UI 展开时紧贴返回键；UI 隐去时平滑移至左上安全区边角，平板端同步放大以匹配大屏比例。 */}
                <div
                    data-testid="android-fullscreen-track-info"
                    data-hud-hidden={hudVisible ? 'false' : 'true'}
                    className={`pointer-events-none relative z-10 mr-auto flex min-w-0 flex-1 items-center transition-transform duration-300 ease-out ${trackInfoLayout.containerClass}`}
                    style={{
                        transform: `translate3d(${trackInfoLayout.translateX}px, ${trackInfoLayout.translateY}px, 0)`,
                    }}
                >
                    <div
                        data-testid="android-fullscreen-track-cover"
                        className={`android-hud-track-cover shrink-0 overflow-hidden border transition-[width,height,border-radius] duration-300 ease-out ${trackInfoLayout.coverClass}`}
                    >
                        {headerArtwork ? (
                            <img src={headerArtwork} alt="" decoding="async" className="h-full w-full object-cover" />
                        ) : (
                            <div className="flex h-full w-full items-center justify-center opacity-60">
                                <Disc3 size={trackInfoLayout.discIconSize} />
                            </div>
                        )}
                    </div>
                    <div className="min-w-0 flex-1">
                        <div
                            data-testid="android-fullscreen-track-title"
                            className={`android-hud-track-title truncate font-semibold leading-snug tracking-tight transition-[font-size] duration-300 ease-out ${trackInfoLayout.titleClass}`}
                        >
                            {currentSongName}
                        </div>
                        <div
                            data-testid="android-fullscreen-track-artist"
                            className={`android-hud-track-artist truncate leading-snug transition-[font-size] duration-300 ease-out ${trackInfoLayout.artistClass}`}
                        >
                            {artistLabel}
                        </div>
                    </div>
                </div>

                {onOpenSettings && (
                    <button
                        ref={fullscreenSettingsRef}
                        type="button"
                        onClick={onOpenSettings}
                        aria-label={t('android.actions.settings')}
                        inert={!hudVisible || isFullscreenHudExiting}
                        aria-hidden={!hudVisible || isFullscreenHudExiting || undefined}
                        className={`android-touch-target android-hud-pill-btn relative z-10 flex shrink-0 items-center justify-center rounded-full transition-[opacity,transform,background-color] duration-300 active:scale-95 ${
                            isFullscreenHudExiting ? 'pointer-events-none' : hudFade(hudVisible)
                        }`}
                    >
                        <Settings size={20} />
                    </button>
                )}
            </header>

            <footer
                ref={fullscreenFooterRef}
                data-testid="android-player-footer"
                data-hud-exiting={isFullscreenHudExiting ? 'true' : 'false'}
                inert={!hudVisible || isFullscreenHudExiting}
                aria-hidden={!hudVisible || isFullscreenHudExiting || undefined}
                className={`android-surface-tokens android-fullscreen-hud android-player-controls-surface${isDaylight ? ' is-daylight' : ''} ${
                    isFullscreenHudExiting ? 'android-hud-out pointer-events-none' : `android-hud-in ${hudFade(hudVisible)}`
                } android-hud-scrim-bottom fixed inset-x-0 bottom-0 z-10 transition-opacity duration-300 ${
                    isPhoneLandscape ? 'pt-1.5' : 'pt-10'
                }`}
                style={{
                    paddingBottom: isPhoneLandscape
                        ? 'calc(var(--folia-safe-bottom) + 6px)'
                        : 'calc(var(--folia-safe-bottom) + 16px)',
                    paddingLeft: isTablet
                        ? 'calc(var(--folia-safe-left) + 24px)'
                        : 'calc(var(--folia-safe-left) + 12px)',
                    paddingRight: isTablet
                        ? 'calc(var(--folia-safe-right) + 24px)'
                        : 'calc(var(--folia-safe-right) + 12px)',
                }}
            >
                {isTablet ? (
                    <div className="mx-auto w-full max-w-[680px] space-y-2.5">
                        <PlayerDualLikeRow mode="tablet" isActiveSurface={isFullscreenHudInteractive} likeState={likeState} />
                        <div className="mx-auto w-full max-w-[520px] space-y-1.5">
                            <AndroidScrubber
                                currentTime={currentTime}
                                safeDuration={safeDuration}
                                onSeek={onSeek}
                                seekLabel={seekLabel}
                                compact={false}
                                isDaylight={isDaylight}
                            />
                            <PlayerTransportRow mode="tablet" isActiveSurface={isFullscreenHudInteractive} transport={transport} />
                        </div>
                        <div className="pt-0.5">
                            <PlayerActionBar mode="tablet" isActiveSurface={isFullscreenHudInteractive} likeState={likeState} actions={actions} />
                        </div>
                    </div>
                ) : isPhoneLandscape ? (
                    <div className="w-full space-y-0.5">
                        <AndroidScrubber
                            currentTime={currentTime}
                            safeDuration={safeDuration}
                            onSeek={onSeek}
                            seekLabel={seekLabel}
                            compact={true}
                            isDaylight={isDaylight}
                        />
                        <div className="relative z-20 flex w-full items-center gap-3">
                            <PlayerTransportRow mode="phone-landscape" isActiveSurface={isFullscreenHudInteractive} transport={transport} />
                            <PlayerActionBar mode="phone-landscape" isActiveSurface={isFullscreenHudInteractive} likeState={likeState} actions={actions} />
                        </div>
                    </div>
                ) : (
                    <div className="w-full space-y-2.5">
                        <PlayerDualLikeRow mode="phone-portrait" isActiveSurface={isFullscreenHudInteractive} likeState={likeState} />
                        <div className="space-y-1.5">
                            <AndroidScrubber
                                currentTime={currentTime}
                                safeDuration={safeDuration}
                                onSeek={onSeek}
                                seekLabel={seekLabel}
                                compact={false}
                                isDaylight={isDaylight}
                            />
                            <PlayerTransportRow mode="phone-portrait" isActiveSurface={isFullscreenHudInteractive} transport={transport} />
                        </div>
                        <div className="pt-1">
                            <PlayerActionBar mode="phone-portrait" isActiveSurface={isFullscreenHudInteractive} likeState={likeState} actions={actions} />
                        </div>
                    </div>
                )}
            </footer>
        </>
    );
};
