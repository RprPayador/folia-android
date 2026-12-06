import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { MotionValue } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import {
    ChevronLeft,
    Columns2,
    Disc3,
    Heart,
    LayoutGrid,
    ListMusic,
    Maximize2,
    Pause,
    Play,
    Repeat,
    Repeat1,
    Settings,
    SkipBack,
    SkipForward,
    SlidersHorizontal,
    Sparkles,
    Sun,
    X,
} from 'lucide-react';
import { PlayerState, type SongResult, type VisualizerMode } from '../../types';
import type { AudioQualityPreference } from '../../types/onlineMusic';
import { VISUALIZER_REGISTRY, getVisualizerModeLabel } from '../visualizer/registry';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import { getSongAlbumLabel, getSongArtistLabel, getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import { getPlaybackSongKey } from '../../utils/appPlaybackGuards';
import { getAndroidNativePlugin } from '../../utils/androidRuntime';
import { useAndroidUiStore } from './androidUiStore';
import { useAndroidViewport } from './useAndroidViewport';
import './android.css';

// Touch-first Android Player HUD: fullscreen lyrics by default on phones/portrait, toggleable Split Stage on tablet landscape.

export interface AndroidPlayerOverlayProps {
    currentSong: SongResult | null;
    coverUrl: string | null;
    playerState: PlayerState;
    currentTime: MotionValue<number>;
    duration: number;
    loopMode: 'off' | 'all' | 'one';
    isLiked: boolean;
    visualizerMode: VisualizerMode;
    audioQuality: AudioQualityPreference;
    playQueue: SongResult[];
    onBack: () => void;
    onTogglePlay: () => void;
    onPrevTrack: () => void;
    onNextTrack: () => void;
    onSeek: (timeSec: number) => void;
    onToggleLoop: () => void;
    onToggleLike: () => void;
    onVisualizerModeChange: (mode: VisualizerMode) => void;
    onAudioQualityChange: (quality: AudioQualityPreference) => void;
    onPlaySong: (song: SongResult, queue: SongResult[]) => void;
    onOpenLattice?: () => void;
    onOpenSettings?: () => void;
}

const QUALITY_OPTIONS: ReadonlyArray<{ id: AudioQualityPreference; labelKey: string }> = [
    { id: 'standard', labelKey: 'settings.audioQualityStandard' },
    { id: 'high', labelKey: 'settings.audioQualityHigh' },
    { id: 'lossless', labelKey: 'settings.audioQualityLossless' },
    { id: 'hires', labelKey: 'settings.audioQualityHires' },
];

/** DOM-driven lyric styles that run comfortably at 60fps with minimal GPU/thermal load on mobile devices. */
const LIGHTWEIGHT_VISUALIZER_MODES = new Set<string>([
    'monet',
    'classic',
    'cadenza',
    'partita',
    'cappella',
    'still',
    'fume',
]);

const formatClock = (seconds: number): string => {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const whole = Math.floor(seconds);
    const min = Math.floor(whole / 60);
    const sec = whole % 60;
    return `${min}:${String(sec).padStart(2, '0')}`;
};

export const AndroidPlayerOverlay: React.FC<AndroidPlayerOverlayProps> = ({
    currentSong,
    coverUrl,
    playerState,
    currentTime,
    duration,
    loopMode,
    isLiked,
    visualizerMode,
    audioQuality,
    playQueue,
    onBack,
    onTogglePlay,
    onPrevTrack,
    onNextTrack,
    onSeek,
    onToggleLoop,
    onToggleLike,
    onVisualizerModeChange,
    onAudioQualityChange,
    onPlaySong,
    onOpenLattice,
    onOpenSettings,
}) => {
    const { t } = useTranslation();
    const viewport = useAndroidViewport();

    const stageStyle = useAndroidUiStore(state => state.stageStyle);
    const toggleStageStyle = useAndroidUiStore(state => state.toggleStageStyle);
    const isQueueSheetOpen = useAndroidUiStore(state => state.isQueueSheetOpen);
    const setQueueSheetOpen = useAndroidUiStore(state => state.setQueueSheetOpen);
    const isStylePickerOpen = useAndroidUiStore(state => state.isStylePickerOpen);
    const setStylePickerOpen = useAndroidUiStore(state => state.setStylePickerOpen);
    const isQualityPickerOpen = useAndroidUiStore(state => state.isQualityPickerOpen);
    const setQualityPickerOpen = useAndroidUiStore(state => state.setQualityPickerOpen);
    const keepScreenOn = useAndroidUiStore(state => state.keepScreenOn);
    const setKeepScreenOn = useAndroidUiStore(state => state.setKeepScreenOn);

    const [hudVisible, setHudVisible] = useState(true);
    const [displaySec, setDisplaySec] = useState(() => currentTime.get());
    const [scrubbingSec, setScrubbingSec] = useState<number | null>(null);
    const hudTimerRef = useRef<number | null>(null);
    const lastClockSyncRef = useRef(0);

    const isPlaying = playerState === PlayerState.PLAYING;
    // Split Stage is offered on tablet landscape (default) and optional on wide landscape; phones & portrait default to Fullscreen Lyrics.
    const canSplitLandscape = viewport.isLandscape && viewport.width >= 900;
    const isSplitLandscape = canSplitLandscape && (stageStyle === 'split' || (stageStyle === 'auto' && viewport.profile === 'tablet-landscape'));

    // Sync HTML attributes driving GPU-composited Split Stage framing and hiding desktop chrome.
    useEffect(() => {
        const root = document.documentElement;
        root.setAttribute('data-android-stage', isSplitLandscape ? 'split-landscape' : 'fullscreen');
        root.setAttribute('data-android-player-hud', 'active');
        return () => {
            root.removeAttribute('data-android-stage');
            root.removeAttribute('data-android-player-hud');
        };
    }, [isSplitLandscape]);

    // Sync optional Keep-Screen-On wake flag to native Android window.
    useEffect(() => {
        const plugin = getAndroidNativePlugin();
        if (!plugin) return undefined;
        void plugin.setKeepScreenOn({ enabled: keepScreenOn }).catch(() => undefined);
        return () => {
            void plugin.setKeepScreenOn({ enabled: false }).catch(() => undefined);
        };
    }, [keepScreenOn]);

    // Throttle progress bar clock reads to ~4Hz so slider stays smooth without per-frame React churn.
    useEffect(() => {
        setDisplaySec(currentTime.get());
        return currentTime.on('change', next => {
            const now = performance.now();
            if (now - lastClockSyncRef.current >= 250) {
                lastClockSyncRef.current = now;
                setDisplaySec(next);
            }
        });
    }, [currentTime]);

    // Auto-hide fullscreen HUD after 4s while playing; keep visible in Split Stage or when paused/sheets open.
    const anySheetOpen = isQueueSheetOpen || isStylePickerOpen || isQualityPickerOpen;
    useEffect(() => {
        if (hudTimerRef.current !== null) {
            window.clearTimeout(hudTimerRef.current);
            hudTimerRef.current = null;
        }
        if (isSplitLandscape || !isPlaying || anySheetOpen) {
            setHudVisible(true);
            return undefined;
        }
        if (hudVisible) {
            hudTimerRef.current = window.setTimeout(() => {
                hudTimerRef.current = null;
                setHudVisible(false);
            }, 4000);
        }
        return () => {
            if (hudTimerRef.current !== null) {
                window.clearTimeout(hudTimerRef.current);
                hudTimerRef.current = null;
            }
        };
    }, [anySheetOpen, hudVisible, isPlaying, isSplitLandscape]);

    const rawArtwork = coverUrl || (currentSong ? getSongCoverUrl(currentSong) : '') || '';
    const largeArtwork = rawArtwork ? getSizedCoverUrl(rawArtwork, 1000) : '';
    const artistLabel = currentSong ? (getSongArtistLabel(currentSong) || t('player.unknownArtist')) : '';
    const albumLabel = currentSong ? getSongAlbumLabel(currentSong) : '';
    const safeDuration = Number.isFinite(duration) && duration > 0
        ? duration
        : Math.max(0, (currentSong?.durationMs ?? 0) / 1000);
    const activeTimeSec = scrubbingSec ?? displaySec;
    const progressPercent = safeDuration > 0 ? Math.min(100, Math.max(0, (activeTimeSec / safeDuration) * 100)) : 0;

    const currentSongKey = currentSong ? getPlaybackSongKey(currentSong) : null;
    const { lightweightStyles, visualEngineStyles } = useMemo(() => {
        const all = VISUALIZER_REGISTRY.map(entry => ({
            mode: entry.mode,
            label: getVisualizerModeLabel(entry.mode, t),
        }));
        return {
            lightweightStyles: all.filter(item => LIGHTWEIGHT_VISUALIZER_MODES.has(item.mode)),
            visualEngineStyles: all.filter(item => !LIGHTWEIGHT_VISUALIZER_MODES.has(item.mode)),
        };
    }, [t]);

    const commitSeek = (value: number) => {
        setScrubbingSec(null);
        if (Number.isFinite(value)) {
            onSeek(Math.max(0, Math.min(safeDuration || value, value)));
        }
    };

    const renderScrubber = () => (
        <div className="w-full">
            <div className="relative flex h-12 items-center">
                <div className="h-[5px] w-full overflow-hidden rounded-full bg-white/20">
                    <div
                        className="h-full rounded-full bg-white transition-[width] duration-150"
                        style={{ width: `${progressPercent}%` }}
                    />
                </div>
                <input
                    type="range"
                    min={0}
                    max={Math.max(1, safeDuration)}
                    step={0.5}
                    value={Math.min(safeDuration, activeTimeSec)}
                    aria-label={t('android.actions.seekProgress')}
                    onChange={event => {
                        const val = Number(event.target.value);
                        setScrubbingSec(val);
                    }}
                    onPointerUp={event => commitSeek(Number((event.target as HTMLInputElement).value))}
                    onPointerCancel={event => commitSeek(Number((event.target as HTMLInputElement).value))}
                    onKeyUp={event => {
                        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
                            commitSeek(Number((event.target as HTMLInputElement).value));
                        }
                    }}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
            </div>
            <div className="-mt-1.5 flex justify-between text-xs font-medium tabular-nums text-white/80">
                <span>{formatClock(activeTimeSec)}</span>
                <span>{formatClock(safeDuration)}</span>
            </div>
        </div>
    );

    const renderTransportRow = (largeTablet = false) => (
        <div className="flex w-full items-center justify-between gap-2">
            <button
                type="button"
                onClick={onToggleLoop}
                aria-label={t('android.actions.loopMode')}
                className={`android-touch-target flex items-center justify-center rounded-full transition-colors ${
                    loopMode === 'off' ? 'text-white/55' : 'bg-white/14 text-white'
                }`}
            >
                {loopMode === 'one' ? <Repeat1 size={22} /> : <Repeat size={22} />}
            </button>

            <button
                type="button"
                onClick={onPrevTrack}
                aria-label={t('android.actions.previous')}
                className="flex h-14 w-14 items-center justify-center rounded-full text-white/90 transition-transform active:scale-90"
            >
                <SkipBack size={largeTablet ? 28 : 25} fill="currentColor" />
            </button>

            <button
                type="button"
                onClick={onTogglePlay}
                data-testid="android-player-toggle-play"
                aria-label={isPlaying ? t('android.meta.paused') : t('android.meta.nowPlaying')}
                className={`flex items-center justify-center rounded-full bg-white text-zinc-950 shadow-xl transition-transform active:scale-95 ${
                    largeTablet ? 'h-[72px] w-[72px]' : 'h-16 w-16'
                }`}
            >
                {isPlaying
                    ? <Pause size={largeTablet ? 28 : 26} fill="currentColor" />
                    : <Play size={largeTablet ? 28 : 26} fill="currentColor" className="translate-x-0.5" />}
            </button>

            <button
                type="button"
                onClick={onNextTrack}
                aria-label={t('android.actions.next')}
                className="flex h-14 w-14 items-center justify-center rounded-full text-white/90 transition-transform active:scale-90"
            >
                <SkipForward size={largeTablet ? 28 : 25} fill="currentColor" />
            </button>

            <button
                type="button"
                onClick={onToggleLike}
                aria-label={t('player.like')}
                className={`android-touch-target flex items-center justify-center rounded-full transition-transform active:scale-90 ${
                    isLiked ? 'text-rose-400' : 'text-white/70'
                }`}
            >
                <Heart size={22} fill={isLiked ? 'currentColor' : 'none'} />
            </button>
        </div>
    );

    const renderActionChips = (allowWrap = false) => (
        <div
            className={
                allowWrap
                    ? 'flex w-full flex-wrap items-center justify-center gap-2 py-0.5'
                    : 'android-chip-strip mx-auto flex w-fit max-w-full flex-nowrap items-center justify-start gap-2.5 overflow-x-auto py-0.5'
            }
        >
            {onOpenLattice && (
                <button
                    type="button"
                    onClick={onOpenLattice}
                    data-testid="android-player-lattice-btn"
                    className="inline-flex h-11 min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-white/12 px-3.5 text-xs font-medium text-white active:scale-95"
                >
                    <LayoutGrid size={15} />
                    <span>{t('home.lattice')}</span>
                </button>
            )}

            {canSplitLandscape && (
                <button
                    type="button"
                    onClick={() => toggleStageStyle(isSplitLandscape)}
                    data-testid="android-stage-mode-toggle"
                    className="inline-flex h-11 min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-white/12 px-3.5 text-xs font-medium text-white active:scale-95"
                >
                    {isSplitLandscape ? <Maximize2 size={15} /> : <Columns2 size={15} />}
                    <span>{isSplitLandscape ? t('android.actions.fullscreenLyrics') : t('android.actions.splitStage')}</span>
                </button>
            )}

            <button
                type="button"
                onClick={() => setStylePickerOpen(true)}
                data-testid="android-lyric-style-btn"
                className="inline-flex h-11 min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-white/12 px-3.5 text-xs font-medium text-white active:scale-95"
            >
                <Sparkles size={15} />
                <span>{t('android.actions.lyricStyle')}</span>
            </button>

            <button
                type="button"
                onClick={() => setQualityPickerOpen(true)}
                data-testid="android-quality-btn"
                className="inline-flex h-11 min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-white/12 px-3.5 text-xs font-medium text-white active:scale-95"
            >
                <SlidersHorizontal size={15} />
                <span>{t('android.actions.quality')}</span>
            </button>

            <button
                type="button"
                onClick={() => setQueueSheetOpen(true)}
                data-testid="android-queue-btn"
                className="inline-flex h-11 min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-white/12 px-3.5 text-xs font-medium text-white active:scale-95"
            >
                <ListMusic size={15} />
                <span>{t('android.actions.queue')}</span>
            </button>

            <button
                type="button"
                onClick={() => setKeepScreenOn(!keepScreenOn)}
                className={`inline-flex h-11 min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium active:scale-95 ${
                    keepScreenOn
                        ? 'border-amber-400/60 bg-amber-400/20 text-amber-100'
                        : 'border-white/15 bg-white/12 text-white/90'
                }`}
            >
                <Sun size={15} />
                <span>{t('android.actions.keepScreenOn')}</span>
            </button>
        </div>
    );

    const renderStyleGroup = (title: string, styles: ReadonlyArray<{ mode: VisualizerMode; label: string }>) => (
        <div className="space-y-2">
            <div className="text-xs font-semibold tracking-wide text-white/60">{title}</div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {styles.map(style => {
                    const active = style.mode === visualizerMode;
                    return (
                        <button
                            key={style.mode}
                            type="button"
                            onClick={() => {
                                onVisualizerModeChange(style.mode);
                                setStylePickerOpen(false);
                            }}
                            className={`android-touch-target rounded-2xl border px-3 py-2.5 text-sm font-medium transition-colors ${
                                active
                                    ? 'border-white bg-white text-zinc-950 font-semibold'
                                    : 'border-white/12 bg-white/6 text-white/85'
                            }`}
                        >
                            {style.label}
                        </button>
                    );
                })}
            </div>
        </div>
    );

    return (
        <div className="pointer-events-none fixed inset-0 z-[75] text-white" data-testid="android-player-overlay">
            {/* Fullscreen tap catcher to reveal/hide HUD on touchscreens */}
            {!isSplitLandscape && !anySheetOpen && (
                <button
                    type="button"
                    aria-label={t('android.meta.tapStageHint')}
                    onClick={() => setHudVisible(prev => !prev)}
                    className="pointer-events-auto fixed inset-0 z-0 bg-transparent"
                />
            )}

            {/* Split Stage — Tablet Landscape Left 42% Editorial Pedestal (opaque dark surface, zero full-panel blur cost) */}
            {isSplitLandscape && (
                <aside
                    data-testid="android-split-stage-left"
                    className="pointer-events-auto fixed inset-y-0 left-0 z-10 flex w-[42%] flex-col justify-between overflow-hidden border-r border-white/10 bg-[#0b0b0f]/95 px-7"
                    style={{
                        paddingTop: 'calc(var(--folia-safe-top) + 16px)',
                        paddingBottom: 'calc(var(--folia-safe-bottom) + 20px)',
                        paddingLeft: 'calc(var(--folia-safe-left) + 24px)',
                    }}
                >
                    {/* Subtle GPU-free ambient lighting gradient animating opacity only (no filter blur repaints) */}
                    <div
                        aria-hidden="true"
                        className={`pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_34%,rgba(255,255,255,0.12)_0%,rgba(255,255,255,0.03)_42%,transparent_72%)] ${isPlaying ? 'android-stage-halo' : 'opacity-25'}`}
                    />

                    <div className="relative z-10 flex items-center justify-between gap-2">
                        <button
                            type="button"
                            onClick={onBack}
                            data-testid="android-player-back"
                            className="android-touch-target inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/10 px-4 text-sm font-medium text-white active:scale-95"
                        >
                            <ChevronLeft size={20} />
                            <span>{t('android.actions.backToLibrary')}</span>
                        </button>
                        {onOpenSettings && (
                            <button
                                type="button"
                                onClick={onOpenSettings}
                                aria-label={t('android.actions.settings')}
                                className="android-touch-target flex items-center justify-center rounded-full border border-white/12 bg-white/10 text-white/90"
                            >
                                <Settings size={20} />
                            </button>
                        )}
                    </div>

                    <div className="relative z-10 my-auto flex flex-col items-center py-3">
                        <div className="relative aspect-square w-full max-w-[290px]">
                            <div className="relative h-full w-full overflow-hidden rounded-[28px] border border-white/15 bg-zinc-900 shadow-[0_24px_64px_rgba(0,0,0,0.6)]">
                                {largeArtwork ? (
                                    <img
                                        src={largeArtwork}
                                        alt={currentSong?.name ?? ''}
                                        className="h-full w-full object-cover"
                                    />
                                ) : (
                                    <div className="flex h-full w-full items-center justify-center opacity-35">
                                        <Disc3 size={64} />
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="mt-5 w-full max-w-[360px] text-center">
                            <h2 className="truncate text-xl font-bold tracking-tight sm:text-2xl">
                                {currentSong?.name ?? 'Folia'}
                            </h2>
                            <p className="mt-1 truncate text-sm text-white/75 sm:text-[15px]">
                                {artistLabel}{albumLabel ? ` · ${albumLabel}` : ''}
                            </p>
                        </div>
                    </div>

                    <div className="relative z-10 mx-auto w-full max-w-[520px] space-y-3">
                        <div className="mx-auto w-full max-w-[380px] space-y-3">
                            {renderScrubber()}
                            {renderTransportRow(true)}
                        </div>
                        {renderActionChips(true)}
                    </div>
                </aside>
            )}

            {/* Fullscreen Lyrics HUD (default on phone portrait/landscape & tablet portrait; always-reachable >=48dp Back button) */}
            {!isSplitLandscape && (
                <>
                    <header
                        className="pointer-events-none fixed inset-x-0 top-0 z-10 flex items-center justify-between gap-2 px-4 pb-6"
                        style={{
                            paddingTop: 'calc(var(--folia-safe-top) + 10px)',
                            paddingLeft: 'calc(var(--folia-safe-left) + 16px)',
                            paddingRight: 'calc(var(--folia-safe-right) + 16px)',
                        }}
                    >
                        <div
                            aria-hidden="true"
                            className={`pointer-events-none fixed inset-x-0 top-0 h-32 bg-gradient-to-b from-black/80 via-black/40 to-transparent transition-opacity duration-250 ${
                                hudVisible ? 'opacity-100' : 'opacity-0'
                            }`}
                        />
                        <button
                            type="button"
                            onClick={onBack}
                            data-testid="android-player-back"
                            aria-label={t('android.actions.backToLibrary')}
                            className={`android-touch-target pointer-events-auto relative z-10 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/55 px-3.5 text-sm font-medium text-white transition-opacity duration-250 active:scale-95 ${
                                hudVisible ? 'opacity-100' : 'opacity-55'
                            }`}
                        >
                            <ChevronLeft size={20} />
                            {hudVisible && <span className="hidden sm:inline">{t('android.actions.backToLibrary')}</span>}
                        </button>

                        <div
                            className={`relative z-10 min-w-0 flex-1 text-center transition-opacity duration-250 ${
                                hudVisible ? 'opacity-100' : 'opacity-0'
                            }`}
                        >
                            <div className="truncate text-sm font-semibold sm:text-base">{currentSong?.name ?? ''}</div>
                            <div className="truncate text-xs text-white/80 sm:text-sm">{artistLabel}</div>
                        </div>

                        {onOpenSettings ? (
                            <button
                                type="button"
                                onClick={onOpenSettings}
                                aria-label={t('android.actions.settings')}
                                className={`android-touch-target relative z-10 flex items-center justify-center rounded-full border border-white/15 bg-black/55 text-white transition-opacity duration-250 ${
                                    hudVisible ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
                                }`}
                            >
                                <Settings size={20} />
                            </button>
                        ) : <span className="w-12" />}
                    </header>

                    <footer
                        className={`fixed inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/90 via-black/65 to-transparent px-4 pt-8 transition-opacity duration-250 ${
                            hudVisible ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
                        }`}
                        style={{
                            paddingBottom: 'calc(var(--folia-safe-bottom) + 14px)',
                            paddingLeft: 'calc(var(--folia-safe-left) + 16px)',
                            paddingRight: 'calc(var(--folia-safe-right) + 16px)',
                        }}
                    >
                        <div className="mx-auto max-w-2xl space-y-2.5">
                            {renderScrubber()}
                            {renderTransportRow(false)}
                            {renderActionChips()}
                        </div>
                    </footer>
                </>
            )}

            {/* Lyric Style Quick-Switcher Sheet grouped by Mobile GPU Cost */}
            {isStylePickerOpen && (
                <div
                    className="pointer-events-auto fixed inset-0 z-30 flex items-end justify-center bg-black/70 sm:items-center sm:p-4"
                    onClick={() => setStylePickerOpen(false)}
                >
                    <div
                        className="max-h-[78vh] w-full max-w-lg overflow-hidden rounded-t-3xl border border-white/12 bg-[#121218] p-5 shadow-2xl sm:rounded-3xl"
                        style={{ paddingBottom: 'calc(var(--folia-safe-bottom) + 18px)' }}
                        onClick={event => event.stopPropagation()}
                    >
                        <div className="flex items-center justify-between pb-3">
                            <h3 className="text-base font-bold sm:text-lg">{t('android.actions.lyricStyle')}</h3>
                            <button
                                type="button"
                                onClick={() => setStylePickerOpen(false)}
                                aria-label={t('android.actions.close')}
                                className="android-touch-target flex items-center justify-center rounded-full"
                            >
                                <X size={20} />
                            </button>
                        </div>
                        <div className="android-scroll max-h-[58vh] space-y-5 overflow-y-auto pr-1">
                            {renderStyleGroup(t('android.meta.styleLightweight'), lightweightStyles)}
                            {renderStyleGroup(t('android.meta.styleVisualEngine'), visualEngineStyles)}
                        </div>
                    </div>
                </div>
            )}

            {/* Audio Quality Picker Sheet */}
            {isQualityPickerOpen && (
                <div
                    className="pointer-events-auto fixed inset-0 z-30 flex items-end justify-center bg-black/70 sm:items-center sm:p-4"
                    onClick={() => setQualityPickerOpen(false)}
                >
                    <div
                        className="w-full max-w-sm rounded-t-3xl border border-white/12 bg-[#121218] p-5 shadow-2xl sm:rounded-3xl"
                        style={{ paddingBottom: 'calc(var(--folia-safe-bottom) + 18px)' }}
                        onClick={event => event.stopPropagation()}
                    >
                        <div className="flex items-center justify-between pb-3">
                            <h3 className="text-base font-bold sm:text-lg">{t('android.actions.quality')}</h3>
                            <button
                                type="button"
                                onClick={() => setQualityPickerOpen(false)}
                                aria-label={t('android.actions.close')}
                                className="android-touch-target flex items-center justify-center rounded-full"
                            >
                                <X size={20} />
                            </button>
                        </div>
                        <div className="space-y-2.5">
                            {QUALITY_OPTIONS.map(option => {
                                const active = option.id === audioQuality;
                                return (
                                    <button
                                        key={option.id}
                                        type="button"
                                        onClick={() => {
                                            onAudioQualityChange(option.id);
                                            setQualityPickerOpen(false);
                                        }}
                                        className={`android-touch-target flex w-full items-center justify-between rounded-2xl border px-4 py-3 text-sm font-medium ${
                                            active
                                                ? 'border-white bg-white text-zinc-950 font-semibold'
                                                : 'border-white/12 bg-white/6 text-white/90'
                                        }`}
                                    >
                                        <span>{t(option.labelKey)}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>
            )}

            {/* Play Queue Drawer */}
            {isQueueSheetOpen && (
                <div
                    className="pointer-events-auto fixed inset-0 z-30 flex items-end justify-center bg-black/70 sm:items-center sm:p-4"
                    onClick={() => setQueueSheetOpen(false)}
                >
                    <div
                        className="flex max-h-[78vh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-white/12 bg-[#121218] p-5 shadow-2xl sm:rounded-3xl"
                        style={{ paddingBottom: 'calc(var(--folia-safe-bottom) + 16px)' }}
                        onClick={event => event.stopPropagation()}
                    >
                        <div className="flex shrink-0 items-center justify-between pb-3">
                            <h3 className="text-base font-bold sm:text-lg">
                                {t('android.actions.queue')} ({playQueue.length})
                            </h3>
                            <button
                                type="button"
                                onClick={() => setQueueSheetOpen(false)}
                                aria-label={t('android.actions.close')}
                                className="android-touch-target flex items-center justify-center rounded-full"
                            >
                                <X size={20} />
                            </button>
                        </div>
                        <div className="android-scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto">
                            {playQueue.length === 0 ? (
                                <div className="py-12 text-center text-sm text-white/60">
                                    {t('android.meta.queueEmpty')}
                                </div>
                            ) : playQueue.map((song, idx) => {
                                const songKey = getPlaybackSongKey(song);
                                const isActive = currentSongKey !== null && songKey === currentSongKey;
                                return (
                                    <button
                                        key={`${songKey}:${idx}`}
                                        type="button"
                                        onClick={() => {
                                            onPlaySong(song, playQueue);
                                            setQueueSheetOpen(false);
                                        }}
                                        className={`flex min-h-[56px] w-full items-center gap-3 rounded-2xl px-3 py-2 text-left ${
                                            isActive ? 'bg-white/14 text-white font-semibold' : 'active:bg-white/10'
                                        }`}
                                    >
                                        <span className="w-7 shrink-0 text-center text-xs tabular-nums text-white/65">
                                            {idx + 1}
                                        </span>
                                        <div className="min-w-0 flex-1">
                                            <div className="truncate text-sm font-medium sm:text-[15px]">{song.name}</div>
                                            <div className="truncate text-xs text-white/70">
                                                {getSongArtistLabel(song) || t('player.unknownArtist')}
                                            </div>
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default AndroidPlayerOverlay;
