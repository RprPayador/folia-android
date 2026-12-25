import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useIsPresent, type MotionValue } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { List, useListRef, type RowComponentProps } from 'react-window';
import {
    ChevronLeft,
    Columns2,
    Disc3,
    FolderHeart,
    Heart,
    LayoutGrid,
    ListMusic,
    ListPlus,
    Maximize2,
    Music2,
    Palette,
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
    Volume2,
    X,
} from 'lucide-react';
import { PlayerState, type SongResult, type ThemeMode, type VisualizerMode } from '../../types';
import type { AudioQualityPreference } from '../../types/onlineMusic';
import { VISUALIZER_REGISTRY, getVisualizerModeLabel } from '../visualizer/registry';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import { getSongAlbumLabel, getSongArtistLabel, getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import { getPlaybackSongKey } from '../../utils/appPlaybackGuards';
import { computeAndroidQueueListHeight } from '../../utils/androidRuntime';
import { useOnlineProviderAccountStore } from '../../stores/useOnlineProviderAccountStore';
import { canOpenPlaylistPickerFor, openAddSongsToPlaylist } from '../../stores/useAddToPlaylistStore';
import { useWallChromeIdle } from '../wall/useWallChromeIdle';
import { useReducedMotionFor } from '../../hooks/useReducedMotionFor';
import { schedulePrewarmLatticeLyricsChunk } from '../app/lattice/lyrics/prewarmLatticeLyrics';
import {
    resolveAndroidDualLikeState,
    resolveAndroidQualityPickerState,
    shouldReplaceCloudLikeWithAddToPlaylist,
} from './androidLikeState';
import { useAndroidUiStore } from './androidUiStore';
import { useAndroidViewport } from './useAndroidViewport';
import './android.css';

// Touch-first Android Player HUD: fullscreen lyrics by default on phones/portrait, toggleable Split Stage on tablet landscape.
// 两种舞台的控件都由同一个空闲时钟管（useWallChromeIdle）：播放中且没有面板开着时，空闲 3.5 秒后整层控件隐去，
// 分屏与全屏一样；暂停或面板开着时常显。曲目信息（封面小卡 + 歌名）在全屏里是角落里的常驻小卡，不跟着隐去。
// 分屏的左栏常驻挂载、靠 transform 滑进滑出（合成器动画），右边的歌词层改几何（left / width）用同一时长过渡，
// 所以两种舞台之间不再瞬跳。

export interface AndroidPlayerOverlayProps {
    currentSong: SongResult | null;
    coverUrl: string | null;
    playerState: PlayerState;
    currentTime: MotionValue<number>;
    duration: number;
    loopMode: 'off' | 'all' | 'one';
    isLiked: boolean;
    isLocalLiked?: boolean;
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
    onToggleLocalLike?: () => void;
    onToggleCloudLike?: () => void;
    onVisualizerModeChange: (mode: VisualizerMode) => void;
    onAudioQualityChange: (quality: AudioQualityPreference) => void;
    onPlaySong: (song: SongResult, queue: SongResult[]) => void;
    onOpenLattice?: () => void;
    onOpenSettings?: () => void;
    bgMode?: ThemeMode;
    hasAiTheme?: boolean;
    hasCustomTheme?: boolean;
    isGeneratingTheme?: boolean;
    onSelectThemeMode?: (mode: ThemeMode) => void;
    onGenerateTheme?: () => Promise<unknown> | void;
    onOpenThemePark?: () => void;
    onOpenAiSettings?: () => void;
}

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

const LARGE_ARTWORK_PX = 600;
const HEADER_ARTWORK_PX = 256;
const BACKDROP_ARTWORK_PX = 96;
const QUEUE_THUMB_PX = 96;
const QUEUE_ROW_HEIGHT = 62;

const readSafeBottomPx = (): number => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return 0;
    const raw = window.getComputedStyle(document.documentElement).getPropertyValue('--folia-safe-bottom').trim();
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

export interface FullscreenTrackInfoLayout {
    translateX: number;
    translateY: number;
    coverSizePx: number;
    containerClass: string;
    coverClass: string;
    titleClass: string;
    artistClass: string;
    discIconSize: number;
}

/**
 * Computes fullscreen player top track-info positioning and sizing:
 * - HUD visible: preserves original layout beside the Back button (`translateX: 0, translateY: 0`).
 * - HUD hidden: slides smoothly into the top-left safe corner where the hidden Back button sat;
 *   on tablets (e.g., Tab S8U) enlarges cover & typography for balanced large-screen proportion.
 */
export const resolveFullscreenTrackInfoLayout = ({
    isTablet,
    isPhoneLandscape,
    hudVisible,
}: {
    isTablet: boolean;
    isPhoneLandscape: boolean;
    hudVisible: boolean;
}): FullscreenTrackInfoLayout => {
    if (isTablet) {
        if (!hudVisible) {
            return {
                translateX: -54,
                translateY: 2,
                coverSizePx: 84,
                containerClass: 'max-w-[560px] gap-4',
                coverClass: 'h-[84px] w-[84px] rounded-2xl',
                titleClass: 'text-[22px]',
                artistClass: 'mt-1 text-[16px]',
                discIconSize: 30,
            };
        }
        return {
            translateX: 0,
            translateY: 0,
            coverSizePx: 64,
            containerClass: 'max-w-[460px] gap-3.5',
            coverClass: 'h-16 w-16 rounded-xl',
            titleClass: 'text-[18px]',
            artistClass: 'mt-0.5 text-[14px]',
            discIconSize: 24,
        };
    }

    if (isPhoneLandscape) {
        return {
            translateX: hudVisible ? 0 : -58,
            translateY: hudVisible ? 0 : -2,
            coverSizePx: hudVisible ? 44 : 40,
            containerClass: 'max-w-[420px] gap-2.5',
            coverClass: hudVisible ? 'h-11 w-11 rounded-[8px]' : 'h-10 w-10 rounded-[8px]',
            titleClass: hudVisible ? 'text-[14px]' : 'text-[13.5px]',
            artistClass: 'mt-0.5 text-[11.5px]',
            discIconSize: 18,
        };
    }

    return {
        translateX: hudVisible ? 0 : -58,
        translateY: hudVisible ? 0 : -4,
        coverSizePx: hudVisible ? 52 : 46,
        containerClass: hudVisible ? 'gap-3' : 'max-w-[280px] gap-2.5',
        coverClass: hudVisible ? 'h-[52px] w-[52px] rounded-[10px]' : 'h-[46px] w-[46px] rounded-[9px]',
        titleClass: hudVisible ? 'text-[15.5px]' : 'text-[14.5px]',
        artistClass: hudVisible ? 'mt-0.5 text-[12.5px]' : 'mt-0.5 text-[12px]',
        discIconSize: 20,
    };
};

interface QueueDrawerRowProps {
    playQueue: SongResult[];
    currentSongKey: string | null;
    unknownArtistLabel: string;
    onSelectSong: (song: SongResult) => void;
}

const QueueDrawerRow = ({
    index,
    style,
    playQueue,
    currentSongKey,
    unknownArtistLabel,
    onSelectSong,
}: RowComponentProps<QueueDrawerRowProps>): React.ReactElement | null => {
    const song = playQueue.at(index);
    if (!song) return null;
    const songKey = getPlaybackSongKey(song);
    const isActive = currentSongKey !== null && songKey === currentSongKey;
    const thumbUrl = getSongCoverUrl(song);
    const sizedThumb = thumbUrl ? getSizedCoverUrl(thumbUrl, QUEUE_THUMB_PX) : '';
    const durationLabel = typeof song.durationMs === 'number' && Number.isFinite(song.durationMs) && song.durationMs > 0
        ? formatClock(song.durationMs / 1000)
        : '';
    return (
        <div style={style} className="pb-1.5">
            <button
                type="button"
                onClick={() => onSelectSong(song)}
                data-testid="android-queue-row"
                aria-current={isActive ? 'true' : undefined}
                className={`android-list-row flex h-[56px] w-full items-center gap-2.5 rounded-2xl px-2.5 py-2 text-left transition-[transform,background-color] active:scale-[0.99] ${
                    isActive ? 'bg-white/14 font-semibold text-white' : 'active:bg-white/10'
                }`}
            >
                <span
                    className="flex w-6 shrink-0 items-center justify-center text-xs tabular-nums text-white/65"
                    style={isActive ? { color: 'var(--android-accent, #f7f4ee)' } : undefined}
                >
                    {isActive ? <Volume2 size={15} data-testid="android-queue-playing-icon" aria-hidden="true" /> : index + 1}
                </span>
                <div
                    data-testid="android-queue-row-thumb"
                    className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[6px] bg-white/10 text-white/55"
                >
                    {sizedThumb ? (
                        <img
                            src={sizedThumb}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            className="h-full w-full object-cover"
                        />
                    ) : (
                        <Music2 size={16} aria-hidden="true" />
                    )}
                </div>
                <div className="min-w-0 flex-1">
                    <div
                        className="truncate text-sm font-medium sm:text-[15px]"
                        style={isActive ? { color: 'var(--android-accent, #f7f4ee)' } : undefined}
                    >
                        {song.name}
                    </div>
                    <div className="truncate text-xs text-white/70">
                        {getSongArtistLabel(song) || unknownArtistLabel}
                    </div>
                </div>
                {durationLabel && (
                    <span
                        data-testid="android-queue-row-duration"
                        className="shrink-0 text-xs tabular-nums text-white/55"
                    >
                        {durationLabel}
                    </span>
                )}
            </button>
        </div>
    );
};

/** 控件隐去的过渡类：显示时立刻接上，隐藏时淡出并停止接指针。 */
const hudFade = (visible: boolean) => (visible
    ? 'pointer-events-auto opacity-100'
    : 'pointer-events-none opacity-0');

/** Isolates 4Hz progress clock updates so AndroidPlayerOverlay does not re-render its whole HUD during playback. */
const ANDROID_SCRUBBER_KEY_STEP_SEC = 5;
const ANDROID_SCRUBBER_COARSE_STEP_SEC = 15;
const ANDROID_SCRUBBER_SETTLE_MS = 150;

const isAndroidScrubberSeekKey = (key: string): boolean => (
    key === 'ArrowLeft'
    || key === 'ArrowRight'
    || key === 'ArrowUp'
    || key === 'ArrowDown'
    || key === 'PageUp'
    || key === 'PageDown'
    || key === 'Home'
    || key === 'End'
);

export const AndroidScrubber = React.memo(function AndroidScrubber({
    currentTime,
    safeDuration,
    onSeek,
    seekLabel,
    compact = false,
}: {
    currentTime: MotionValue<number>;
    safeDuration: number;
    onSeek: (timeSec: number) => void;
    seekLabel: string;
    compact?: boolean;
}) {
    const [displaySec, setDisplaySec] = useState(() => currentTime.get());
    const [scrubbingSec, setScrubbingSec] = useState<number | null>(null);
    const lastClockSyncRef = useRef(0);
    const pendingKeySeekRef = useRef<number | null>(null);
    const keySeekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearKeySeekTimer = useCallback(() => {
        if (keySeekTimerRef.current !== null) {
            clearTimeout(keySeekTimerRef.current);
            keySeekTimerRef.current = null;
        }
    }, []);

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

    useEffect(() => () => {
        clearKeySeekTimer();
    }, [clearKeySeekTimer]);

    const activeTimeSec = scrubbingSec ?? displaySec;
    const isScrubbing = scrubbingSec !== null;
    const progressPercent = safeDuration > 0 ? Math.min(100, Math.max(0, (activeTimeSec / safeDuration) * 100)) : 0;

    const commitSeek = useCallback((value: number) => {
        clearKeySeekTimer();
        pendingKeySeekRef.current = null;
        setScrubbingSec(null);
        if (Number.isFinite(value)) {
            onSeek(Math.max(0, Math.min(safeDuration || value, value)));
        }
    }, [clearKeySeekTimer, onSeek, safeDuration]);

    const flushPendingKeySeek = useCallback(() => {
        clearKeySeekTimer();
        const pending = pendingKeySeekRef.current;
        if (pending === null) return;
        commitSeek(pending);
    }, [clearKeySeekTimer, commitSeek]);

    const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (!isAndroidScrubberSeekKey(event.key)) return;
        event.preventDefault();
        event.stopPropagation();

        const base = pendingKeySeekRef.current ?? activeTimeSec;
        let rawNext = base;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
            rawNext = base - ANDROID_SCRUBBER_KEY_STEP_SEC;
        } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
            rawNext = base + ANDROID_SCRUBBER_KEY_STEP_SEC;
        } else if (event.key === 'PageDown') {
            rawNext = base - ANDROID_SCRUBBER_COARSE_STEP_SEC;
        } else if (event.key === 'PageUp') {
            rawNext = base + ANDROID_SCRUBBER_COARSE_STEP_SEC;
        } else if (event.key === 'Home') {
            rawNext = 0;
        } else if (event.key === 'End') {
            rawNext = safeDuration;
        }

        const next = Math.max(0, Math.min(safeDuration, rawNext));
        pendingKeySeekRef.current = next;
        setScrubbingSec(next);
        clearKeySeekTimer();
        keySeekTimerRef.current = setTimeout(() => {
            flushPendingKeySeek();
        }, ANDROID_SCRUBBER_SETTLE_MS);
    };

    return (
        <div className="flex w-full items-center gap-2.5">
            <span
                className={`w-9 shrink-0 text-right text-[11px] tabular-nums transition-colors ${
                    isScrubbing ? 'font-semibold text-white' : 'font-medium text-white/70'
                }`}
            >
                {formatClock(activeTimeSec)}
            </span>
            <div
                data-scrubbing={isScrubbing ? 'true' : 'false'}
                className={`android-scrubber relative flex h-11 min-w-0 flex-1 items-center ${compact ? '-my-1' : ''}`}
                style={{ '--android-scrubber-progress': `${progressPercent / 100}` } as React.CSSProperties}
            >
                <input
                    type="range"
                    min={0}
                    max={Math.max(1, safeDuration)}
                    step={0.5}
                    value={Math.min(safeDuration, activeTimeSec)}
                    aria-label={seekLabel}
                    aria-valuetext={`${formatClock(activeTimeSec)} / ${formatClock(safeDuration)}`}
                    onChange={event => {
                        const val = Number(event.target.value);
                        setScrubbingSec(val);
                    }}
                    onPointerUp={event => commitSeek(Number((event.target as HTMLInputElement).value))}
                    onPointerCancel={event => commitSeek(Number((event.target as HTMLInputElement).value))}
                    onKeyDown={handleKeyDown}
                    onKeyUp={event => {
                        if (isAndroidScrubberSeekKey(event.key)) {
                            flushPendingKeySeek();
                        }
                    }}
                    onBlur={() => {
                        if (pendingKeySeekRef.current !== null) {
                            flushPendingKeySeek();
                        }
                    }}
                    className="android-scrubber-input absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                />
                <div className="android-scrubber-track h-1 w-full overflow-hidden rounded-full bg-white/25">
                    <div className="android-scrubber-fill h-full w-full rounded-full bg-white" />
                </div>
                <div
                    aria-hidden="true"
                    className="android-scrubber-thumb-track pointer-events-none absolute inset-y-0 left-2 right-2"
                >
                    <span
                        data-testid="android-scrubber-bubble"
                        data-visible={isScrubbing ? 'true' : 'false'}
                        className="android-scrubber-bubble pointer-events-none absolute bottom-full right-0 mb-0.5 whitespace-nowrap rounded-full bg-zinc-950/90 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-white shadow-[0_4px_14px_rgba(0,0,0,0.45)] ring-1 ring-white/15"
                    >
                        {formatClock(activeTimeSec)}
                    </span>
                    <span className="android-scrubber-thumb absolute right-0 top-1/2 h-3.5 w-3.5 rounded-full bg-white shadow-[0_1px_6px_rgba(0,0,0,0.45)]" />
                </div>
            </div>
            <span className="w-9 shrink-0 text-[11px] font-medium tabular-nums text-white/70">
                {formatClock(safeDuration)}
            </span>
        </div>
    );
});

const AndroidPlayerOverlayInner: React.FC<AndroidPlayerOverlayProps> = ({
    currentSong,
    coverUrl,
    playerState,
    currentTime,
    duration,
    loopMode,
    isLiked,
    isLocalLiked = false,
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
    onToggleLocalLike,
    onToggleCloudLike,
    onVisualizerModeChange,
    onAudioQualityChange,
    onPlaySong,
    onOpenLattice,
    onOpenSettings,
    bgMode = 'default',
    hasAiTheme = false,
    hasCustomTheme = false,
    isGeneratingTheme = false,
    onSelectThemeMode,
    onGenerateTheme,
    onOpenThemePark,
    onOpenAiSettings,
}) => {
    const { t } = useTranslation();
    const viewport = useAndroidViewport();
    const isPresent = useIsPresent();
    const reduceMicroMotion = useReducedMotionFor('uiMicroMotion');
    const onlineAccounts = useOnlineProviderAccountStore(state => state.accounts);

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

    const isPlaying = playerState === PlayerState.PLAYING;
    // Split Stage is offered on tablet landscape (default) and optional on wide landscape; phones & portrait default to Fullscreen Lyrics.
    const canSplitLandscape = viewport.isLandscape && viewport.width >= 900;
    const isSplitLandscape = canSplitLandscape && (stageStyle === 'split' || (stageStyle === 'auto' && viewport.profile === 'tablet-landscape'));

    // Sync HTML attributes driving the Split Stage framing and hiding desktop chrome.
    // Release immediately when AnimatePresence begins exiting so Home fade-in never conflicts.
    useEffect(() => {
        const root = document.documentElement;
        if (!isPresent) {
            root.removeAttribute('data-android-stage');
            root.removeAttribute('data-android-player-hud');
            return undefined;
        }
        root.setAttribute('data-android-stage', isSplitLandscape ? 'split-landscape' : 'fullscreen');
        root.setAttribute('data-android-player-hud', 'active');
        return () => {
            root.removeAttribute('data-android-stage');
            root.removeAttribute('data-android-player-hud');
        };
    }, [isPresent, isSplitLandscape]);

    // Keep-Screen-On is synced centrally in useAndroidNativeBridge (combining this toggle with Playback settings).
    // Warm the Lattice lyric/Pixi JS chunk off the enter path (module parse/eval only, zero WebGL
    // context or GPU textures) so entering Lattice from the player never stalls on cold module eval.
    useEffect(() => schedulePrewarmLatticeLyricsChunk(400), []);

    // Auto-hide every control after 3.5s without any pointer/key/wheel activity while playing; paused or with a sheet
    // open they stay. Any press, move or key wakes them (the hook listens on window), so a tap on the stage is enough.
    const anySheetOpen = isQueueSheetOpen || isStylePickerOpen || isQualityPickerOpen;
    const hudIdle = useWallChromeIdle(isPlaying && !anySheetOpen);
    const hudVisible = !hudIdle;

    const rawArtwork = coverUrl || (currentSong ? getSongCoverUrl(currentSong) : '') || '';
    const largeArtwork = rawArtwork ? getSizedCoverUrl(rawArtwork, LARGE_ARTWORK_PX) : '';
    const headerArtwork = rawArtwork ? getSizedCoverUrl(rawArtwork, HEADER_ARTWORK_PX) : '';
    const backdropArtwork = canSplitLandscape && rawArtwork ? getSizedCoverUrl(rawArtwork, BACKDROP_ARTWORK_PX) : '';
    const artistLabel = currentSong ? (getSongArtistLabel(currentSong) || t('player.unknownArtist')) : '';
    const albumLabel = currentSong ? getSongAlbumLabel(currentSong) : '';
    const safeDuration = Number.isFinite(duration) && duration > 0
        ? duration
        : Math.max(0, (currentSong?.durationMs ?? 0) / 1000);
    const isPhonePortrait = !viewport.isTablet && !viewport.isLandscape;
    const isPhoneLandscape = !viewport.isTablet && viewport.isLandscape;
    const dualLikes = useMemo(
        () => resolveAndroidDualLikeState(currentSong, isLocalLiked, onlineAccounts),
        [currentSong, isLocalLiked, onlineAccounts],
    );
    const qualityPicker = useMemo(
        () => resolveAndroidQualityPickerState(currentSong, audioQuality),
        [audioQuality, currentSong],
    );
    const cloudLikeLabel = dualLikes.cloud.providerLabel
        ? t('android.likes.cloudLike', { provider: dualLikes.cloud.providerLabel })
        : t('android.likes.cloudLikeGeneric');
    const cloudDisabledHint = (() => {
        switch (dualLikes.cloud.disabledReason) {
            case 'signed-out':
                return t('android.likes.cloudRequiresSignIn', {
                    provider: dualLikes.cloud.providerLabel || t('android.likes.cloudLikeGeneric'),
                });
            case 'non-online':
                return t('android.likes.cloudRequiresOnline');
            case 'unsupported':
                return t('android.likes.cloudUnsupported');
            case 'stage':
                return t('status.stageLikeUnavailable');
            default:
                return '';
        }
    })();
    const cloudShortStatus = dualLikes.cloud.disabledReason === 'signed-out'
        ? t('android.likes.signedOutShort')
        : dualLikes.cloud.disabledReason === 'non-online'
            ? t('android.likes.nonOnlineShort')
            : '';
    const localLikeLabel = t('android.likes.localFavorite');
    const addToPlaylistLabel = t('android.actions.addToPlaylist');
    const replaceCloudWithPlaylistAction = shouldReplaceCloudLikeWithAddToPlaylist(dualLikes.cloud);
    const canAddCurrentToPlaylist = Boolean(currentSong && canOpenPlaylistPickerFor(currentSong));
    const handleAddCurrentToPlaylist = useCallback(() => {
        if (!currentSong || !canOpenPlaylistPickerFor(currentSong)) return;
        openAddSongsToPlaylist([currentSong]);
    }, [currentSong]);
    const handleCloudLikeClick = onToggleCloudLike ?? onToggleLike;
    const handleLocalLikeClick = onToggleLocalLike ?? onToggleLike;
    // Preserve backward compatibility for callers that only supply `isLiked` without dual callbacks.
    const effectiveCloudLiked = onToggleCloudLike ? dualLikes.cloud.liked : (dualLikes.cloud.disabled ? false : (dualLikes.cloud.liked || isLiked));
    const effectiveLocalLiked = onToggleLocalLike ? dualLikes.local.liked : isLocalLiked;

    const currentSongKey = currentSong ? getPlaybackSongKey(currentSong) : null;
    const queueListRef = useListRef(null);
    const playQueueRef = useRef(playQueue);
    playQueueRef.current = playQueue;

    const handleQueueSelectSong = useCallback((song: SongResult) => {
        onPlaySong(song, playQueueRef.current);
        setQueueSheetOpen(false);
    }, [onPlaySong, setQueueSheetOpen]);

    useEffect(() => {
        if (!isQueueSheetOpen || !currentSongKey || playQueue.length === 0) return undefined;
        const activeIndex = playQueue.findIndex(song => getPlaybackSongKey(song) === currentSongKey);
        if (activeIndex < 0) return undefined;
        const frame = window.requestAnimationFrame(() => {
            queueListRef.current?.scrollToRow({ index: activeIndex, align: 'center', behavior: 'auto' });
        });
        return () => window.cancelAnimationFrame(frame);
    }, [currentSongKey, isQueueSheetOpen, playQueue, queueListRef]);

    const unknownArtistLabel = t('player.unknownArtist');
    const queueRowProps = useMemo<QueueDrawerRowProps>(() => ({
        playQueue,
        currentSongKey,
        unknownArtistLabel,
        onSelectSong: handleQueueSelectSong,
    }), [currentSongKey, handleQueueSelectSong, playQueue, unknownArtistLabel]);
    const queueSafeBottomPx = useMemo(
        () => (isQueueSheetOpen ? readSafeBottomPx() : 0),
        [isQueueSheetOpen, viewport.height, viewport.width],
    );
    const queueListHeight = computeAndroidQueueListHeight(
        viewport.height,
        playQueue.length,
        QUEUE_ROW_HEIGHT,
        queueSafeBottomPx,
    );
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

    // Elapsed — thin track — remaining on one row; the thumb's own position is drawn at the exact value the
    // invisible range input maps to (see .android-scrubber in android.css), so what is touched is what moves.
    const renderScrubber = (compact = false) => (
        <AndroidScrubber
            currentTime={currentTime}
            safeDuration={safeDuration}
            onSeek={onSeek}
            seekLabel={t('android.actions.seekProgress')}
            compact={compact}
        />
    );

    const renderCloudLikeButton = (isActiveSurface: boolean, fullWidth: boolean) => (
        <button
            type="button"
            onClick={handleCloudLikeClick}
            disabled={dualLikes.cloud.disabled}
            data-testid={isActiveSurface ? 'android-cloud-like-btn' : undefined}
            data-like-scope="cloud"
            data-disabled-reason={dualLikes.cloud.disabledReason ?? ''}
            aria-pressed={effectiveCloudLiked}
            aria-label={cloudDisabledHint ? `${cloudLikeLabel} · ${cloudDisabledHint}` : cloudLikeLabel}
            title={cloudDisabledHint || cloudLikeLabel}
            className={`inline-flex min-h-[44px] min-w-0 items-center justify-center gap-1.5 border text-xs font-medium transition-colors ${
                fullWidth ? 'w-full rounded-xl px-2.5' : 'shrink-0 rounded-full px-3.5'
            } ${
                dualLikes.cloud.disabled
                    ? 'cursor-not-allowed border-white/8 bg-white/[0.04] text-white/38'
                    : effectiveCloudLiked
                        ? 'border-rose-400/45 bg-rose-500/22 text-rose-200 active:scale-95'
                        : 'border-white/14 bg-white/[0.09] text-white/90 active:scale-95 active:bg-white/20'
            }`}
        >
            <Heart size={15} fill={effectiveCloudLiked ? 'currentColor' : 'none'} className="shrink-0" />
            <span className="truncate">{cloudLikeLabel}</span>
            {cloudShortStatus && (
                <span className="shrink-0 text-[10px] opacity-75">· {cloudShortStatus}</span>
            )}
        </button>
    );

    const renderLocalLikeButton = (isActiveSurface: boolean, fullWidth: boolean) => (
        <button
            type="button"
            onClick={handleLocalLikeClick}
            disabled={dualLikes.local.disabled}
            data-testid={isActiveSurface ? 'android-local-like-btn' : undefined}
            data-like-scope="local"
            aria-pressed={effectiveLocalLiked}
            aria-label={localLikeLabel}
            title={localLikeLabel}
            className={`inline-flex min-h-[44px] min-w-0 items-center justify-center gap-1.5 border text-xs font-medium transition-colors ${
                fullWidth ? 'w-full rounded-xl px-2.5' : 'shrink-0 rounded-full px-3.5'
            } ${
                dualLikes.local.disabled
                    ? 'cursor-not-allowed border-white/8 bg-white/[0.04] text-white/38'
                    : effectiveLocalLiked
                        ? 'border-amber-300/45 bg-amber-400/20 text-amber-100 active:scale-95'
                        : 'border-white/14 bg-white/[0.09] text-white/90 active:scale-95 active:bg-white/20'
            }`}
        >
            <FolderHeart size={15} className="shrink-0" />
            <span className="truncate">{localLikeLabel}</span>
        </button>
    );

    const renderAddToPlaylistButton = (isActiveSurface: boolean, fullWidth: boolean) => (
        <button
            type="button"
            onClick={handleAddCurrentToPlaylist}
            disabled={!canAddCurrentToPlaylist}
            data-testid={isActiveSurface ? 'android-add-to-playlist-btn' : undefined}
            aria-label={addToPlaylistLabel}
            title={addToPlaylistLabel}
            className={`inline-flex min-h-[44px] min-w-0 items-center justify-center gap-1.5 border text-xs font-medium transition-colors ${
                fullWidth ? 'w-full rounded-xl px-2.5' : 'shrink-0 rounded-full px-3.5'
            } ${
                !canAddCurrentToPlaylist
                    ? 'cursor-not-allowed border-white/8 bg-white/[0.04] text-white/38'
                    : 'border-white/14 bg-white/[0.09] text-white/90 active:scale-95 active:bg-white/20'
            }`}
        >
            <ListPlus size={15} className="shrink-0" />
            <span className="truncate">{addToPlaylistLabel}</span>
        </button>
    );

    const renderPrimarySaveButton = (isActiveSurface: boolean, fullWidth: boolean) => {
        if (replaceCloudWithPlaylistAction) {
            return canAddCurrentToPlaylist ? renderAddToPlaylistButton(isActiveSurface, fullWidth) : null;
        }
        return renderCloudLikeButton(isActiveSurface, fullWidth);
    };

    const renderDualLikeRow = (mode: 'phone-portrait' | 'tablet', isActiveSurface: boolean) => {
        const primaryButton = renderPrimarySaveButton(isActiveSurface, mode === 'phone-portrait');
        return (
            <div
                data-testid={isActiveSurface ? 'android-dual-like-row' : undefined}
                className={
                    mode === 'phone-portrait'
                        ? (primaryButton ? 'grid w-full grid-cols-2 gap-2' : 'grid w-full grid-cols-1 gap-2')
                        : 'flex w-full flex-wrap items-center justify-center gap-2'
                }
            >
                {primaryButton}
                {renderLocalLikeButton(isActiveSurface, mode === 'phone-portrait')}
            </div>
        );
    };

    const renderTransportRow = (
        mode: 'phone-portrait' | 'phone-landscape' | 'tablet',
        isActiveSurface: boolean,
    ) => {
        const isTabletMode = mode === 'tablet';
        const isCompactLandscape = mode === 'phone-landscape';
        const skipButtonClass = isCompactLandscape
            ? 'flex h-11 w-11 items-center justify-center rounded-full text-white/90 transition-transform active:scale-90'
            : 'flex h-14 w-14 items-center justify-center rounded-full text-white/90 transition-transform active:scale-90';
        const playButtonClass = isTabletMode
            ? 'h-[68px] w-[68px]'
            : isCompactLandscape
                ? 'h-[54px] w-[54px]'
                : 'h-16 w-16';
        const skipIconSize = isTabletMode ? 27 : isCompactLandscape ? 21 : 25;
        const playIconSize = isTabletMode ? 27 : isCompactLandscape ? 24 : 26;

        return (
            <div className={isCompactLandscape ? 'flex shrink-0 items-center gap-1' : 'flex w-full items-center justify-between gap-2'}>
                <button
                    type="button"
                    onClick={onToggleLoop}
                    aria-label={t('android.actions.loopMode')}
                    className={`android-touch-target flex items-center justify-center rounded-full transition-colors active:scale-90 ${
                        loopMode === 'off' ? 'text-white/50' : 'text-white'
                    }`}
                >
                    {loopMode === 'one' ? <Repeat1 size={21} /> : <Repeat size={21} />}
                </button>

                <button
                    type="button"
                    onClick={onPrevTrack}
                    aria-label={t('android.actions.previous')}
                    className={skipButtonClass}
                >
                    <SkipBack size={skipIconSize} fill="currentColor" />
                </button>

                <button
                    type="button"
                    onClick={onTogglePlay}
                    data-testid={isActiveSurface ? 'android-player-toggle-play' : undefined}
                    aria-label={isPlaying ? t('android.meta.paused') : t('android.meta.nowPlaying')}
                    className={`flex items-center justify-center rounded-full bg-white text-zinc-950 shadow-[0_10px_28px_rgba(0,0,0,0.35)] transition-transform active:scale-95 ${playButtonClass}`}
                >
                    {isPlaying
                        ? <Pause size={playIconSize} fill="currentColor" />
                        : <Play size={playIconSize} fill="currentColor" className="translate-x-0.5" />}
                </button>

                <button
                    type="button"
                    onClick={onNextTrack}
                    aria-label={t('android.actions.next')}
                    className={skipButtonClass}
                >
                    <SkipForward size={skipIconSize} fill="currentColor" />
                </button>

                <button
                    type="button"
                    onClick={() => setQueueSheetOpen(true)}
                    data-testid={isActiveSurface ? 'android-queue-btn' : undefined}
                    aria-label={t('android.actions.queue')}
                    className={`android-touch-target flex items-center justify-center rounded-full transition-colors active:scale-90 ${
                        isQueueSheetOpen ? 'text-white' : 'text-white/75'
                    }`}
                >
                    <ListMusic size={21} />
                </button>
            </div>
        );
    };

    const renderActionBar = (
        mode: 'phone-portrait' | 'phone-landscape' | 'tablet',
        isActiveSurface: boolean,
    ) => {
        if (mode === 'phone-portrait') {
            const tileBase = 'flex min-h-[54px] min-w-0 flex-col items-center justify-center gap-1 rounded-2xl border px-1 py-1.5 text-[10.5px] font-medium leading-[1.15] transition-colors active:scale-95';
            const tileNeutral = 'border-white/10 bg-white/[0.08] text-white/92 active:bg-white/20';
            const tileLabelClass = 'w-full break-words line-clamp-2 text-center';
            return (
                <div
                    data-testid={isActiveSurface ? 'android-player-bottom-actions' : undefined}
                    className="grid w-full grid-flow-col auto-cols-fr gap-1.5"
                >
                    {onOpenLattice && (
                        <button
                            type="button"
                            onClick={onOpenLattice}
                            data-testid={isActiveSurface ? 'android-player-lattice-btn' : undefined}
                            className={`${tileBase} ${tileNeutral}`}
                        >
                            <LayoutGrid size={18} className="shrink-0" />
                            <span className={tileLabelClass}>{t('home.lattice')}</span>
                        </button>
                    )}

                    <button
                        type="button"
                        onClick={() => setStylePickerOpen(true)}
                        data-testid={isActiveSurface ? 'android-lyric-style-btn' : undefined}
                        className={`${tileBase} ${tileNeutral}`}
                    >
                        <Sparkles size={18} className="shrink-0" />
                        <span className={tileLabelClass}>{t('android.actions.lyricStyle')}</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => setQualityPickerOpen(true)}
                        data-testid={isActiveSurface ? 'android-quality-btn' : undefined}
                        className={`${tileBase} ${tileNeutral}`}
                    >
                        <SlidersHorizontal size={18} className="shrink-0" />
                        <span className={tileLabelClass}>{t('android.actions.quality')}</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => setKeepScreenOn(!keepScreenOn)}
                        data-testid={isActiveSurface ? 'android-keep-screen-on-btn' : undefined}
                        aria-pressed={keepScreenOn}
                        className={`${tileBase} ${
                            keepScreenOn
                                ? 'border-amber-300/40 bg-amber-400/20 text-amber-100'
                                : tileNeutral
                        }`}
                    >
                        <Sun size={18} className="shrink-0" />
                        <span className={tileLabelClass}>{t('android.actions.keepScreenOn')}</span>
                    </button>
                </div>
            );
        }

        if (mode === 'phone-landscape') {
            const pillBase = 'inline-flex min-h-[44px] min-w-0 items-center justify-center gap-1 rounded-xl border px-1.5 text-[11px] font-medium transition-colors active:scale-95';
            const pillNeutral = 'border-white/10 bg-white/[0.08] text-white/92 active:bg-white/20';
            return (
                <div
                    data-testid={isActiveSurface ? 'android-player-bottom-actions' : undefined}
                    className="grid min-w-0 flex-1 grid-flow-col auto-cols-fr gap-1.5"
                >
                    {renderPrimarySaveButton(isActiveSurface, true)}
                    {renderLocalLikeButton(isActiveSurface, true)}
                    {onOpenLattice && (
                        <button
                            type="button"
                            onClick={onOpenLattice}
                            data-testid={isActiveSurface ? 'android-player-lattice-btn' : undefined}
                            className={`${pillBase} ${pillNeutral}`}
                        >
                            <LayoutGrid size={15} className="shrink-0" />
                            <span className="truncate">{t('home.lattice')}</span>
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => setStylePickerOpen(true)}
                        data-testid={isActiveSurface ? 'android-lyric-style-btn' : undefined}
                        className={`${pillBase} ${pillNeutral}`}
                    >
                        <Sparkles size={15} className="shrink-0" />
                        <span className="truncate">{t('android.actions.lyricStyle')}</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setQualityPickerOpen(true)}
                        data-testid={isActiveSurface ? 'android-quality-btn' : undefined}
                        className={`${pillBase} ${pillNeutral}`}
                    >
                        <SlidersHorizontal size={15} className="shrink-0" />
                        <span className="truncate">{t('android.actions.quality')}</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setKeepScreenOn(!keepScreenOn)}
                        data-testid={isActiveSurface ? 'android-keep-screen-on-btn' : undefined}
                        aria-pressed={keepScreenOn}
                        className={`${pillBase} ${
                            keepScreenOn
                                ? 'border-amber-300/40 bg-amber-400/20 text-amber-100'
                                : pillNeutral
                        }`}
                    >
                        <Sun size={15} className="shrink-0" />
                        <span className="truncate">{t('android.actions.keepScreenOn')}</span>
                    </button>
                </div>
            );
        }

        // Tablet fullscreen and tablet split-stage keep compact centered pills instead of stretching wide.
        return (
            <div
                data-testid={isActiveSurface ? 'android-player-bottom-actions' : undefined}
                className="flex w-full flex-wrap items-center justify-center gap-2"
            >
                {onOpenLattice && (
                    <button
                        type="button"
                        onClick={onOpenLattice}
                        data-testid={isActiveSurface ? 'android-player-lattice-btn' : undefined}
                        className="inline-flex h-10 min-h-[44px] shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-xs font-medium text-white/90 active:scale-95 active:bg-white/20"
                    >
                        <LayoutGrid size={15} />
                        <span>{t('home.lattice')}</span>
                    </button>
                )}

                {canSplitLandscape && (
                    <button
                        type="button"
                        onClick={() => toggleStageStyle(isSplitLandscape)}
                        data-testid={isActiveSurface ? 'android-stage-mode-toggle' : undefined}
                        className="inline-flex h-10 min-h-[44px] shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-xs font-medium text-white/90 active:scale-95 active:bg-white/20"
                    >
                        {isSplitLandscape ? <Maximize2 size={15} /> : <Columns2 size={15} />}
                        <span>{isSplitLandscape ? t('android.actions.fullscreenLyrics') : t('android.actions.splitStage')}</span>
                    </button>
                )}

                <button
                    type="button"
                    onClick={() => setStylePickerOpen(true)}
                    data-testid={isActiveSurface ? 'android-lyric-style-btn' : undefined}
                    className="inline-flex h-10 min-h-[44px] shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-xs font-medium text-white/90 active:scale-95 active:bg-white/20"
                >
                    <Sparkles size={15} />
                    <span>{t('android.actions.lyricStyle')}</span>
                </button>

                <button
                    type="button"
                    onClick={() => setQualityPickerOpen(true)}
                    data-testid={isActiveSurface ? 'android-quality-btn' : undefined}
                    className="inline-flex h-10 min-h-[44px] shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-xs font-medium text-white/90 active:scale-95 active:bg-white/20"
                >
                    <SlidersHorizontal size={15} />
                    <span>{t('android.actions.quality')}</span>
                </button>

                <button
                    type="button"
                    onClick={() => setKeepScreenOn(!keepScreenOn)}
                    data-testid={isActiveSurface ? 'android-keep-screen-on-btn' : undefined}
                    aria-pressed={keepScreenOn}
                    className={`inline-flex h-10 min-h-[44px] shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium active:scale-95 ${
                        keepScreenOn
                            ? 'bg-amber-400/20 text-amber-100'
                            : 'bg-white/10 text-white/90 active:bg-white/20'
                    }`}
                >
                    <Sun size={15} />
                    <span>{t('android.actions.keepScreenOn')}</span>
                </button>
            </div>
        );
    };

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
                            className={`android-touch-target rounded-2xl border px-3 py-2.5 text-sm font-medium transition-[transform,background-color,border-color] active:scale-95 ${
                                active
                                    ? 'border-white bg-white font-semibold text-zinc-950 active:bg-white/90'
                                    : 'border-white/12 bg-white/6 text-white/85 active:bg-white/16'
                            }`}
                        >
                            {style.label}
                        </button>
                    );
                })}
            </div>
        </div>
    );

    const sheetBackdropTransition = { duration: reduceMicroMotion ? 0 : 0.2, ease: 'easeOut' as const };
    const sheetPanelTransition = { duration: reduceMicroMotion ? 0 : 0.24, ease: [0.22, 1, 0.36, 1] as const };

    return (
        <div
            className={`pointer-events-none fixed inset-0 z-[75] text-white${!isPresent ? ' android-player-exiting' : ''}`}
            data-testid="android-player-overlay"
            data-exiting={!isPresent ? 'true' : undefined}
            inert={!isPresent || undefined}
        >
            {/* Fullscreen Lyrics HUD (default on phone portrait/landscape & tablet portrait). Mounted only while it is the
                stage, so its controls are the only ones on screen; it fades in where the split panel has slid away. */}
            {!isSplitLandscape && (
                <>
                    <header
                        data-testid="android-player-header"
                        className={`android-hud-in pointer-events-none fixed inset-x-0 top-0 z-10 flex items-center gap-3 ${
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
                            className={`pointer-events-none fixed inset-x-0 top-0 bg-gradient-to-b from-black/60 via-black/25 to-transparent transition-opacity duration-300 ${
                                isPhoneLandscape ? 'h-20' : 'h-32'
                            } ${
                                hudVisible ? 'opacity-100' : 'opacity-0'
                            }`}
                        />
                        <button
                            type="button"
                            onClick={onBack}
                            data-testid="android-player-back"
                            aria-label={t('android.actions.backToLibrary')}
                            className={`android-touch-target relative z-10 inline-flex shrink-0 items-center justify-center rounded-full bg-black/45 text-white transition-opacity duration-300 active:scale-95 ${hudFade(hudVisible)}`}
                        >
                            <ChevronLeft size={22} />
                        </button>

                        {/* 左上角当前曲目信息：UI 展开时紧贴返回键；UI 隐去时平滑移至左上安全区边角，平板端同步放大以匹配大屏比例。 */}
                        {(() => {
                            const trackInfoLayout = resolveFullscreenTrackInfoLayout({
                                isTablet: viewport.isTablet,
                                isPhoneLandscape,
                                hudVisible,
                            });
                            return (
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
                                        className={`shrink-0 overflow-hidden border border-white/15 bg-white/10 shadow-[0_6px_18px_rgba(0,0,0,0.38)] transition-[width,height,border-radius] duration-300 ease-out ${trackInfoLayout.coverClass}`}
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
                                            className={`truncate font-semibold leading-snug tracking-tight text-white [text-shadow:0_1px_10px_rgba(0,0,0,0.58)] transition-[font-size] duration-300 ease-out ${trackInfoLayout.titleClass}`}
                                        >
                                            {currentSong?.name ?? ''}
                                        </div>
                                        <div
                                            data-testid="android-fullscreen-track-artist"
                                            className={`truncate leading-snug text-white/75 [text-shadow:0_1px_8px_rgba(0,0,0,0.52)] transition-[font-size] duration-300 ease-out ${trackInfoLayout.artistClass}`}
                                        >
                                            {artistLabel}
                                        </div>
                                    </div>
                                </div>
                            );
                        })()}

                        {onOpenSettings && (
                            <button
                                type="button"
                                onClick={onOpenSettings}
                                aria-label={t('android.actions.settings')}
                                className={`android-touch-target relative z-10 flex shrink-0 items-center justify-center rounded-full bg-black/45 text-white transition-[opacity,transform,background-color] duration-300 active:scale-95 active:bg-white/20 ${hudFade(hudVisible)}`}
                            >
                                <Settings size={20} />
                            </button>
                        )}
                    </header>

                    <footer
                        data-testid="android-player-footer"
                        className={`android-hud-in fixed inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/85 via-black/50 to-transparent transition-opacity duration-300 ${
                            isPhoneLandscape ? 'pt-1.5' : 'pt-10'
                        } ${hudFade(hudVisible)}`}
                        style={{
                            paddingBottom: isPhoneLandscape
                                ? 'calc(var(--folia-safe-bottom) + 6px)'
                                : 'calc(var(--folia-safe-bottom) + 16px)',
                            paddingLeft: viewport.isTablet
                                ? 'calc(var(--folia-safe-left) + 24px)'
                                : 'calc(var(--folia-safe-left) + 12px)',
                            paddingRight: viewport.isTablet
                                ? 'calc(var(--folia-safe-right) + 24px)'
                                : 'calc(var(--folia-safe-right) + 12px)',
                        }}
                    >
                        {viewport.isTablet ? (
                            <div className="mx-auto w-full max-w-[680px] space-y-2.5">
                                {renderDualLikeRow('tablet', true)}
                                <div className="mx-auto w-full max-w-[520px] space-y-1.5">
                                    {renderScrubber(false)}
                                    {renderTransportRow('tablet', true)}
                                </div>
                                <div className="pt-0.5">{renderActionBar('tablet', true)}</div>
                            </div>
                        ) : isPhoneLandscape ? (
                            <div className="w-full space-y-0.5">
                                {renderScrubber(true)}
                                <div className="relative z-20 flex w-full items-center gap-3">
                                    {renderTransportRow('phone-landscape', true)}
                                    {renderActionBar('phone-landscape', true)}
                                </div>
                            </div>
                        ) : (
                            <div className="w-full space-y-2.5">
                                {renderDualLikeRow('phone-portrait', true)}
                                <div className="space-y-1.5">
                                    {renderScrubber(false)}
                                    {renderTransportRow('phone-portrait', true)}
                                </div>
                                <div className="pt-1">{renderActionBar('phone-portrait', true)}</div>
                            </div>
                        )}
                    </footer>
                </>
            )}

            {/* Split Stage — Tablet Landscape Left 42% panel. Always mounted: it slides in and out on the compositor
                (transform), in step with the lyric surface's own geometry transition. The artwork itself, blurred and
                darkened, is the panel's ground, so the two halves read as one picture instead of a black slab. */}
            <aside
                data-testid="android-split-stage-left"
                inert={!isSplitLandscape}
                className={`android-split-panel fixed inset-y-0 left-0 z-10 flex w-[42%] flex-col justify-between overflow-hidden px-7 ${isSplitLandscape ? 'is-on' : ''}`}
                style={{
                    paddingTop: 'calc(var(--folia-safe-top) + 16px)',
                    paddingBottom: 'calc(var(--folia-safe-bottom) + 20px)',
                    paddingLeft: 'calc(var(--folia-safe-left) + 24px)',
                }}
            >
                {backdropArtwork && (
                    <img
                        aria-hidden="true"
                        src={backdropArtwork}
                        alt=""
                        decoding="async"
                        className="android-split-backdrop pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover blur-md saturate-125"
                    />
                )}
                <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/60 via-black/50 to-black/75"
                />

                <div className={`relative z-10 flex items-center justify-between gap-2 transition-opacity duration-300 ${hudFade(hudVisible)}`}>
                    <button
                        type="button"
                        onClick={onBack}
                        data-testid={isSplitLandscape ? 'android-player-back' : undefined}
                        className="android-touch-target inline-flex items-center gap-1.5 rounded-full bg-black/35 px-4 text-sm font-medium text-white active:scale-95"
                    >
                        <ChevronLeft size={20} />
                        <span>{t('android.actions.backToLibrary')}</span>
                    </button>
                    {onOpenSettings && (
                        <button
                            type="button"
                            onClick={onOpenSettings}
                            aria-label={t('android.actions.settings')}
                            className="android-touch-target flex items-center justify-center rounded-full bg-black/35 text-white/90"
                        >
                            <Settings size={20} />
                        </button>
                    )}
                </div>

                <div className="relative z-10 my-auto flex flex-col items-center py-2">
                    <div className="relative aspect-square w-full max-w-[268px]">
                        <div className="relative h-full w-full overflow-hidden rounded-[28px] border border-white/15 bg-zinc-900 shadow-[0_24px_64px_rgba(0,0,0,0.6)]">
                            {largeArtwork ? (
                                <img
                                    src={largeArtwork}
                                    alt={currentSong?.name ?? ''}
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

                    <div className="mt-4 w-full max-w-[360px] text-center">
                        <h2 className="truncate text-xl font-bold tracking-tight sm:text-2xl">
                            {currentSong?.name ?? 'Folia'}
                        </h2>
                        <p className="mt-1 truncate text-sm text-white/75 sm:text-[15px]">
                            {artistLabel}{albumLabel ? ` · ${albumLabel}` : ''}
                        </p>
                    </div>

                    <div className={`mt-3 w-full max-w-[400px] transition-opacity duration-300 ${hudFade(hudVisible)}`}>
                        {renderDualLikeRow('tablet', isSplitLandscape)}
                    </div>
                </div>

                <div className={`relative z-10 mx-auto w-full max-w-[520px] space-y-2 transition-opacity duration-300 ${hudFade(hudVisible)}`}>
                    <div className="mx-auto w-full max-w-[400px] space-y-1">
                        {renderScrubber(false)}
                        {renderTransportRow('tablet', isSplitLandscape)}
                    </div>
                    {renderActionBar('tablet', isSplitLandscape)}
                </div>
            </aside>

            {/* Lyric Style Quick-Switcher Sheet grouped by Mobile GPU Cost */}
            <AnimatePresence>
                {isStylePickerOpen && (
                    <motion.div
                        key="android-style-picker-sheet"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={sheetBackdropTransition}
                        className="pointer-events-auto fixed inset-0 z-30 flex items-end justify-center bg-black/70 sm:items-center sm:p-4"
                        onClick={() => setStylePickerOpen(false)}
                    >
                        <motion.div
                            initial={reduceMicroMotion ? { opacity: 0 } : { opacity: 0, y: 28 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={reduceMicroMotion ? { opacity: 0 } : { opacity: 0, y: 24 }}
                            transition={sheetPanelTransition}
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
                                    className="android-touch-target flex items-center justify-center rounded-full transition-[transform,background-color] active:scale-90 active:bg-white/15"
                                >
                                    <X size={20} />
                                </button>
                            </div>
                            <div className="android-scroll max-h-[62vh] space-y-5 overflow-y-auto pr-1">
                                {(onGenerateTheme || onOpenThemePark || onSelectThemeMode) && (
                                    <div
                                        data-testid="android-player-theme-section"
                                        className="space-y-2.5 rounded-2xl border border-white/12 bg-white/[0.04] p-3.5"
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-white/75">
                                                <Palette size={14} />
                                                {t('android.ai.playerThemeTitle')}
                                            </span>
                                            {onOpenAiSettings && (
                                                <button
                                                    type="button"
                                                    data-testid="android-player-ai-settings-btn"
                                                    onClick={() => {
                                                        setStylePickerOpen(false);
                                                        onOpenAiSettings();
                                                    }}
                                                    className="min-h-[36px] rounded-lg px-2 text-xs font-medium text-white/70 active:bg-white/10"
                                                >
                                                    {t('options.settingsPageAi')}
                                                </button>
                                            )}
                                        </div>
                                        {onSelectThemeMode && (
                                            <div className="grid grid-cols-3 gap-1.5">
                                                {([
                                                    { id: 'default', label: t('options.themePresetsDefault'), disabled: false },
                                                    { id: 'ai', label: t('player.aiTheme'), disabled: !hasAiTheme },
                                                    { id: 'custom', label: t('options.customTheme'), disabled: !hasCustomTheme },
                                                ] as const).map(item => (
                                                    <button
                                                        key={item.id}
                                                        type="button"
                                                        disabled={item.disabled}
                                                        onClick={() => onSelectThemeMode(item.id)}
                                                        className={`min-h-[42px] rounded-xl border px-2 text-xs font-medium transition-[transform,background-color,border-color] active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 ${
                                                            bgMode === item.id
                                                                ? 'border-white bg-white font-semibold text-zinc-950 active:bg-white/90'
                                                                : 'border-white/12 bg-white/[0.06] text-white/85 active:bg-white/16'
                                                        }`}
                                                    >
                                                        {item.label}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                        <div className="grid grid-cols-2 gap-2">
                                            {onGenerateTheme && (
                                                <button
                                                    type="button"
                                                    data-testid="android-player-generate-theme-btn"
                                                    disabled={!currentSong || isGeneratingTheme}
                                                    onClick={() => void onGenerateTheme()}
                                                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-white px-3 text-xs font-semibold text-zinc-950 transition-transform active:scale-95 disabled:opacity-50"
                                                >
                                                    <Sparkles size={14} className={isGeneratingTheme ? 'animate-spin' : undefined} />
                                                    <span className="truncate">
                                                        {isGeneratingTheme ? t('status.generatingTheme') : t('android.ai.generateAction')}
                                                    </span>
                                                </button>
                                            )}
                                            {onOpenThemePark && (
                                                <button
                                                    type="button"
                                                    data-testid="android-player-theme-park-btn"
                                                    onClick={() => {
                                                        setStylePickerOpen(false);
                                                        onOpenThemePark();
                                                    }}
                                                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.08] px-3 text-xs font-medium text-white active:scale-95"
                                                >
                                                    <Palette size={14} />
                                                    <span className="truncate">{t('options.openThemePark')}</span>
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                )}
                                {renderStyleGroup(t('android.meta.styleLightweight'), lightweightStyles)}
                                {renderStyleGroup(t('android.meta.styleVisualEngine'), visualEngineStyles)}
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Audio Quality Picker Sheet */}
            <AnimatePresence>
                {isQualityPickerOpen && (
                    <motion.div
                        key="android-quality-picker-sheet"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={sheetBackdropTransition}
                        className="pointer-events-auto fixed inset-0 z-30 flex items-end justify-center bg-black/70 pl-[var(--folia-safe-left,0px)] pr-[var(--folia-safe-right,0px)] sm:items-center sm:py-4 sm:pl-[calc(var(--folia-safe-left,0px)+1rem)] sm:pr-[calc(var(--folia-safe-right,0px)+1rem)]"
                        onClick={() => setQualityPickerOpen(false)}
                    >
                        <motion.div
                            initial={reduceMicroMotion ? { opacity: 0 } : { opacity: 0, y: 28 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={reduceMicroMotion ? { opacity: 0 } : { opacity: 0, y: 24 }}
                            transition={sheetPanelTransition}
                            className="flex max-h-[78vh] w-full max-w-sm flex-col overflow-hidden rounded-t-3xl border border-white/12 bg-[#121218] p-5 shadow-2xl sm:rounded-3xl"
                            style={{ paddingBottom: 'calc(var(--folia-safe-bottom) + 18px)' }}
                            onClick={event => event.stopPropagation()}
                        >
                            <div className="flex shrink-0 items-center justify-between pb-3">
                                <h3 className="text-base font-bold sm:text-lg">
                                    {qualityPicker.providerLabel
                                        ? `${t('android.actions.quality')} · ${qualityPicker.providerLabel}`
                                        : t('android.actions.quality')}
                                </h3>
                                <button
                                    type="button"
                                    onClick={() => setQualityPickerOpen(false)}
                                    aria-label={t('android.actions.close')}
                                    className="android-touch-target flex items-center justify-center rounded-full transition-[transform,background-color] active:scale-90 active:bg-white/15"
                                >
                                    <X size={20} />
                                </button>
                            </div>
                            <div className="android-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto" data-testid="android-quality-options">
                                {qualityPicker.options.length === 0 ? (
                                    <p className="rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-white/70">
                                        {t('android.likes.nonOnlineShort')}
                                    </p>
                                ) : qualityPicker.options.map(option => {
                                    const active = option.id === qualityPicker.activeQuality;
                                    return (
                                        <button
                                            key={option.id}
                                            type="button"
                                            data-testid={`android-quality-option-${option.id}`}
                                            onClick={() => {
                                                onAudioQualityChange(option.id);
                                                setQualityPickerOpen(false);
                                            }}
                                            className={`android-touch-target flex w-full items-center justify-between rounded-2xl border px-4 py-3 text-sm font-medium transition-[transform,background-color,border-color] active:scale-[0.98] ${
                                                active
                                                    ? 'border-white bg-white font-semibold text-zinc-950 active:bg-white/90'
                                                    : 'border-white/12 bg-white/6 text-white/90 active:bg-white/16'
                                            }`}
                                        >
                                            <span>{t(option.labelKey)}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Play Queue Drawer */}
            <AnimatePresence>
                {isQueueSheetOpen && (
                    <motion.div
                        key="android-queue-sheet"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={sheetBackdropTransition}
                        className="pointer-events-auto fixed inset-0 z-30 flex items-end justify-center bg-black/70 pl-[var(--folia-safe-left,0px)] pr-[var(--folia-safe-right,0px)] sm:items-center sm:py-4 sm:pl-[calc(var(--folia-safe-left,0px)+1rem)] sm:pr-[calc(var(--folia-safe-right,0px)+1rem)]"
                        onClick={() => setQueueSheetOpen(false)}
                    >
                        <motion.div
                            initial={reduceMicroMotion ? { opacity: 0 } : { opacity: 0, y: 28 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={reduceMicroMotion ? { opacity: 0 } : { opacity: 0, y: 24 }}
                            transition={sheetPanelTransition}
                            className="flex max-h-[78vh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-white/12 bg-[#121218] px-5 pt-2 shadow-2xl sm:rounded-3xl"
                            style={{ paddingBottom: 'calc(var(--folia-safe-bottom) + 16px)' }}
                            onClick={event => event.stopPropagation()}
                        >
                            <div className="flex shrink-0 justify-center pb-2 pt-0.5" aria-hidden="true">
                                <span data-testid="android-queue-drag-handle" className="h-1 w-9 rounded-full bg-white/25" />
                            </div>
                            <div className="flex shrink-0 items-center justify-between pb-2">
                                <h3 className="text-base font-bold sm:text-lg">
                                    {t('android.actions.queue')} ({playQueue.length})
                                </h3>
                                <button
                                    type="button"
                                    onClick={() => setQueueSheetOpen(false)}
                                    aria-label={t('android.actions.close')}
                                    className="android-touch-target flex items-center justify-center rounded-full transition-[transform,background-color] active:scale-90 active:bg-white/15"
                                >
                                    <X size={20} />
                                </button>
                            </div>
                            <div className="min-h-0 flex-1 overflow-hidden">
                                {playQueue.length === 0 ? (
                                    <div className="py-12 text-center text-sm text-white/60">
                                        {t('android.meta.queueEmpty')}
                                    </div>
                                ) : (
                                    <List
                                        listRef={queueListRef}
                                        className="android-scroll"
                                        rowCount={playQueue.length}
                                        rowHeight={QUEUE_ROW_HEIGHT}
                                        rowComponent={QueueDrawerRow}
                                        rowProps={queueRowProps}
                                        overscanCount={5}
                                        style={{ height: queueListHeight, width: '100%' }}
                                    />
                                )}
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

export const AndroidPlayerOverlay = React.memo(AndroidPlayerOverlayInner);

export default AndroidPlayerOverlay;
