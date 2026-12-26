import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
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
import { useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import { canOpenPlaylistPickerFor, openAddSongsToPlaylist } from '../../stores/useAddToPlaylistStore';
import { useDialogA11y } from '../shared/useDialogA11y';
import { useWallChromeIdle } from '../wall/useWallChromeIdle';
import { loopModeIcon, loopModeLabelName } from '../shared/loopModeDisplay';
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
// 空闲时钟仍由 useWallChromeIdle 驱动：全屏态播放中且无面板打开时，空闲 3.5 秒后隐藏顶底交互控件并设为 inert，
// 左上角曲目信息平滑移至安全区边角；平板横屏分屏左栏则保持封面、曲目信息、喜欢行、进度条与主播控常驻可见且可直接交互，
// 仅对顶栏与底部次级工具栏施加柔和轻降噪，任意交互或焦点进入时平滑恢复。
// 分屏的左栏常驻挂载、靠 transform 滑进滑出（合成器动画），全屏顶底栏切回分屏时立即失活并在 220ms 内平滑淡出，
// 与右边的歌词层 420ms 几何过渡自然衔接。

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
    isDaylight?: boolean;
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
const QUEUE_THUMB_PX = 96;
const QUEUE_ROW_HEIGHT = 62;
/** Duration (ms) for the fullscreen HUD header/footer fade-out when transitioning back to split-landscape. */
export const FULLSCREEN_HUD_EXIT_MS = 220;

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
                className={`android-list-row android-queue-row flex h-[56px] w-full items-center gap-2.5 rounded-2xl px-2.5 py-2 text-left transition-[transform,background-color] active:scale-[0.99] ${
                    isActive ? 'is-active' : ''
                }`}
            >
                <span
                    className="android-dialog-subtle flex w-6 shrink-0 items-center justify-center text-xs tabular-nums"
                    style={isActive ? { color: 'var(--android-accent)' } : undefined}
                >
                    {isActive ? <Volume2 size={15} data-testid="android-queue-playing-icon" aria-hidden="true" /> : index + 1}
                </span>
                <div
                    data-testid="android-queue-row-thumb"
                    className="android-dialog-icon-badge flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[6px]"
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
                        style={isActive ? { color: 'var(--android-accent)' } : undefined}
                    >
                        {song.name}
                    </div>
                    <div className="android-dialog-subtle truncate text-xs">
                        {getSongArtistLabel(song) || unknownArtistLabel}
                    </div>
                </div>
                {durationLabel && (
                    <span
                        data-testid="android-queue-row-duration"
                        className="android-dialog-subtle shrink-0 text-xs tabular-nums"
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
    isDaylight = false,
}: {
    currentTime: MotionValue<number>;
    safeDuration: number;
    onSeek: (timeSec: number) => void;
    seekLabel: string;
    compact?: boolean;
    isDaylight?: boolean;
}) {
    const [displaySec, setDisplaySec] = useState(() => currentTime.get());
    const [scrubbingSec, setScrubbingSec] = useState<number | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const lastClockSyncRef = useRef(0);
    const pendingKeySeekRef = useRef<number | null>(null);
    const keySeekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const isPointerScrubbingRef = useRef(false);
    const pointerScrubValueRef = useRef<number | null>(null);
    const activePointerIdRef = useRef<number | null>(null);
    const windowReleaseCleanupRef = useRef<(() => void) | null>(null);

    const clearKeySeekTimer = useCallback(() => {
        if (keySeekTimerRef.current !== null) {
            clearTimeout(keySeekTimerRef.current);
            keySeekTimerRef.current = null;
        }
    }, []);

    const detachWindowPointerListeners = useCallback(() => {
        if (windowReleaseCleanupRef.current) {
            windowReleaseCleanupRef.current();
            windowReleaseCleanupRef.current = null;
        }
    }, []);

    const blurIfFocused = useCallback(() => {
        const input = inputRef.current;
        if (input && typeof document !== 'undefined' && document.activeElement === input) {
            input.blur();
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
        detachWindowPointerListeners();
    }, [clearKeySeekTimer, detachWindowPointerListeners]);

    const activeTimeSec = scrubbingSec ?? displaySec;
    const isScrubbing = scrubbingSec !== null;
    const progressPercent = safeDuration > 0 ? Math.min(100, Math.max(0, (activeTimeSec / safeDuration) * 100)) : 0;

    const commitSeek = useCallback((value: number) => {
        clearKeySeekTimer();
        detachWindowPointerListeners();
        isPointerScrubbingRef.current = false;
        pointerScrubValueRef.current = null;
        activePointerIdRef.current = null;
        pendingKeySeekRef.current = null;
        setScrubbingSec(null);
        if (Number.isFinite(value)) {
            onSeek(Math.max(0, Math.min(safeDuration || value, value)));
        }
    }, [clearKeySeekTimer, detachWindowPointerListeners, onSeek, safeDuration]);

    const finishPointerScrub = useCallback((explicitValue?: number) => {
        if (!isPointerScrubbingRef.current) return;
        const fallbackValue = pointerScrubValueRef.current ?? Number(inputRef.current?.value);
        const nextValue = explicitValue !== undefined && Number.isFinite(explicitValue)
            ? explicitValue
            : fallbackValue;
        commitSeek(nextValue);
        blurIfFocused();
    }, [blurIfFocused, commitSeek]);

    const attachWindowPointerListeners = useCallback(() => {
        if (windowReleaseCleanupRef.current || typeof window === 'undefined') return;
        const handleWindowRelease = (event: PointerEvent) => {
            if (
                activePointerIdRef.current !== null
                && typeof event.pointerId === 'number'
                && event.pointerId !== activePointerIdRef.current
            ) {
                return;
            }
            finishPointerScrub();
        };
        window.addEventListener('pointerup', handleWindowRelease);
        window.addEventListener('pointercancel', handleWindowRelease);
        windowReleaseCleanupRef.current = () => {
            window.removeEventListener('pointerup', handleWindowRelease);
            window.removeEventListener('pointercancel', handleWindowRelease);
        };
    }, [finishPointerScrub]);

    const startPointerScrub = useCallback((input: HTMLInputElement, pointerId?: number) => {
        isPointerScrubbingRef.current = true;
        pointerScrubValueRef.current = Number(input.value);
        if (typeof pointerId === 'number') {
            activePointerIdRef.current = pointerId;
        }
        attachWindowPointerListeners();
    }, [attachWindowPointerListeners]);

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
        <div className={`android-scrubber-root${isDaylight ? ' is-daylight' : ''} flex w-full items-center gap-2.5`}>
            <span
                className={`android-scrubber-time w-9 shrink-0 text-right text-[11px] tabular-nums transition-colors ${
                    isScrubbing ? 'font-semibold' : 'font-medium'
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
                    ref={inputRef}
                    type="range"
                    min={0}
                    max={Math.max(1, safeDuration)}
                    step={0.5}
                    value={Math.min(safeDuration, activeTimeSec)}
                    aria-label={seekLabel}
                    aria-valuetext={`${formatClock(activeTimeSec)} / ${formatClock(safeDuration)}`}
                    onPointerDown={event => {
                        startPointerScrub(event.currentTarget, event.pointerId);
                        if (typeof event.currentTarget.setPointerCapture === 'function' && typeof event.pointerId === 'number') {
                            try {
                                event.currentTarget.setPointerCapture(event.pointerId);
                            } catch {
                                // Synthetic events or detached inputs may reject pointer capture.
                            }
                        }
                    }}
                    onTouchStart={event => {
                        if (!isPointerScrubbingRef.current) {
                            startPointerScrub(event.currentTarget);
                        }
                    }}
                    onChange={event => {
                        const val = Number(event.target.value);
                        if (!isPointerScrubbingRef.current && pendingKeySeekRef.current === null) {
                            commitSeek(val);
                            return;
                        }
                        pointerScrubValueRef.current = val;
                        setScrubbingSec(val);
                    }}
                    onPointerUp={event => finishPointerScrub(Number(event.currentTarget.value))}
                    onPointerCancel={event => finishPointerScrub(Number(event.currentTarget.value))}
                    onLostPointerCapture={event => finishPointerScrub(Number(event.currentTarget.value))}
                    onTouchEnd={event => finishPointerScrub(Number(event.currentTarget.value))}
                    onTouchCancel={event => finishPointerScrub(Number(event.currentTarget.value))}
                    onKeyDown={handleKeyDown}
                    onKeyUp={event => {
                        if (isAndroidScrubberSeekKey(event.key)) {
                            flushPendingKeySeek();
                        }
                    }}
                    onBlur={() => {
                        if (pendingKeySeekRef.current !== null) {
                            flushPendingKeySeek();
                            return;
                        }
                        if (isPointerScrubbingRef.current) {
                            finishPointerScrub();
                            return;
                        }
                        detachWindowPointerListeners();
                        pointerScrubValueRef.current = null;
                        activePointerIdRef.current = null;
                        setScrubbingSec(null);
                    }}
                    className="android-scrubber-input absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                />
                <div className="android-scrubber-track h-1 w-full overflow-hidden rounded-full">
                    <div className="android-scrubber-fill h-full w-full rounded-full" />
                </div>
                <div
                    aria-hidden="true"
                    className="android-scrubber-thumb-track pointer-events-none absolute inset-y-0 left-2 right-2"
                >
                    <span
                        data-testid="android-scrubber-bubble"
                        data-visible={isScrubbing ? 'true' : 'false'}
                        className="android-scrubber-bubble android-hud-pill-btn pointer-events-none absolute bottom-full right-0 mb-0.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums"
                    >
                        {formatClock(activeTimeSec)}
                    </span>
                    <span className="android-scrubber-thumb absolute right-0 top-1/2 h-3.5 w-3.5 rounded-full" />
                </div>
            </div>
            <span className="android-scrubber-time w-9 shrink-0 text-[11px] font-medium tabular-nums">
                {formatClock(safeDuration)}
            </span>
        </div>
    );
});

interface AndroidPlayerBottomSheetProps {
    isOpen: boolean;
    sheetKey: string;
    testId: string;
    dragHandleTestId?: string;
    panelRef: React.RefObject<HTMLDivElement | null>;
    titleId: string;
    title: React.ReactNode;
    closeLabel: string;
    onClose: () => void;
    isDaylight: boolean;
    isCompactLandscape: boolean;
    reduceMicroMotion: boolean;
    maxWidthClass?: string;
    children: React.ReactNode;
}

/** Shared bottom-sheet chrome unifying drag handle, padding, safe-area inset, and landscape height cap across player sheets. */
const AndroidPlayerBottomSheet: React.FC<AndroidPlayerBottomSheetProps> = ({
    isOpen,
    sheetKey,
    testId,
    dragHandleTestId = 'android-sheet-drag-handle',
    panelRef,
    titleId,
    title,
    closeLabel,
    onClose,
    isDaylight,
    isCompactLandscape,
    reduceMicroMotion,
    maxWidthClass = 'max-w-lg',
    children,
}) => {
    const backdropTransition = { duration: reduceMicroMotion ? 0 : 0.2, ease: 'easeOut' as const };
    const panelTransition = { duration: reduceMicroMotion ? 0 : 0.24, ease: [0.22, 1, 0.36, 1] as const };
    const maxHeightClass = isCompactLandscape
        ? 'max-h-[min(88dvh,calc(100dvh-1rem))]'
        : 'max-h-[min(78dvh,calc(100dvh-2rem))]';

    return (
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    key={sheetKey}
                    data-folia-keyboard-window="true"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={backdropTransition}
                    className={`android-surface-tokens${isDaylight ? ' is-daylight' : ''} pointer-events-auto fixed inset-0 z-30 flex items-end justify-center pl-[var(--folia-safe-left,0px)] pr-[var(--folia-safe-right,0px)] sm:items-center sm:py-4 sm:pl-[calc(var(--folia-safe-left,0px)+1rem)] sm:pr-[calc(var(--folia-safe-right,0px)+1rem)]`}
                >
                    <button
                        type="button"
                        tabIndex={-1}
                        aria-hidden="true"
                        className="android-sheet-backdrop absolute inset-0 border-0 p-0"
                        onClick={onClose}
                    />
                    <motion.div
                        ref={panelRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby={titleId}
                        tabIndex={-1}
                        data-testid={testId}
                        initial={reduceMicroMotion ? { opacity: 0 } : { opacity: 0, y: 28 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={reduceMicroMotion ? { opacity: 0 } : { opacity: 0, y: 24 }}
                        transition={panelTransition}
                        className={`android-sheet-panel relative z-10 flex ${maxHeightClass} w-full ${maxWidthClass} flex-col overflow-hidden rounded-t-2xl border px-5 pt-2 sm:rounded-2xl`}
                        style={{ outline: 'none', paddingBottom: 'calc(var(--folia-safe-bottom, 0px) + 16px)' }}
                    >
                        <div className="flex shrink-0 justify-center pb-2 pt-0.5" aria-hidden="true">
                            <span
                                data-testid={dragHandleTestId}
                                className="android-dialog-divider h-1 w-9 rounded-full"
                            />
                        </div>
                        <div className="flex shrink-0 items-center justify-between pb-2">
                            <h3 id={titleId} className="text-base font-bold sm:text-lg">
                                {title}
                            </h3>
                            <button
                                type="button"
                                onClick={onClose}
                                aria-label={closeLabel}
                                className="android-touch-target flex items-center justify-center rounded-full transition-transform active:scale-90"
                            >
                                <X size={20} />
                            </button>
                        </div>
                        {children}
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>
    );
};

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
    isDaylight: isDaylightProp,
}) => {
    const { t } = useTranslation();
    const viewport = useAndroidViewport();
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

    const styleSheetRef = useRef<HTMLDivElement>(null);
    const qualitySheetRef = useRef<HTMLDivElement>(null);
    const queueSheetRef = useRef<HTMLDivElement>(null);
    const styleSheetTitleId = useId();
    const qualitySheetTitleId = useId();
    const queueSheetTitleId = useId();

    const handleCloseStylePicker = useCallback(() => setStylePickerOpen(false), [setStylePickerOpen]);
    const handleCloseQualityPicker = useCallback(() => setQualityPickerOpen(false), [setQualityPickerOpen]);
    const handleCloseQueueSheet = useCallback(() => setQueueSheetOpen(false), [setQueueSheetOpen]);

    useDialogA11y({
        isOpen: isStylePickerOpen,
        panelRef: styleSheetRef,
        onClose: handleCloseStylePicker,
    });
    useDialogA11y({
        isOpen: isQualityPickerOpen,
        panelRef: qualitySheetRef,
        onClose: handleCloseQualityPicker,
    });
    useDialogA11y({
        isOpen: isQueueSheetOpen,
        panelRef: queueSheetRef,
        onClose: handleCloseQueueSheet,
    });

    const isPlaying = playerState === PlayerState.PLAYING;
    // Split Stage is offered on tablet landscape (default) and optional on wide landscape with enough height; phones & portrait default to Fullscreen Lyrics.
    const canSplitLandscape = viewport.isLandscape && viewport.width >= 900 && viewport.height >= 560;
    const isSplitLandscape = canSplitLandscape && (stageStyle === 'split' || (stageStyle === 'auto' && viewport.profile === 'tablet-landscape'));
    const isCompactSplitHeight = isSplitLandscape && viewport.height < 720;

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

    // Auto-hide every control after 3.5s without any pointer/key/wheel/focus activity while playing; paused, with a sheet
    // open, or while keyboard/AT focus stays inside any HUD control they stay visible.
    const fullscreenBackRef = useRef<HTMLButtonElement>(null);
    const fullscreenSettingsRef = useRef<HTMLButtonElement>(null);
    const fullscreenFooterRef = useRef<HTMLElement>(null);
    const splitTopBarRef = useRef<HTMLDivElement>(null);
    const splitLikeRowRef = useRef<HTMLDivElement>(null);
    const splitTransportRef = useRef<HTMLDivElement>(null);
    const splitActionBarRef = useRef<HTMLDivElement>(null);
    const hudFocusTargets = useMemo(() => [
        fullscreenBackRef,
        fullscreenSettingsRef,
        fullscreenFooterRef,
        splitTopBarRef,
        splitLikeRowRef,
        splitTransportRef,
        splitActionBarRef,
    ], []);
    const anySheetOpen = isQueueSheetOpen || isStylePickerOpen || isQualityPickerOpen;
    const hudIdle = useWallChromeIdle(isPlaying && !anySheetOpen, undefined, {
        pauseOnFocusWithin: hudFocusTargets,
    });
    const hudVisible = !hudIdle;
    const splitIdleHidden = isSplitLandscape && !hudVisible;

    // Keep fullscreen HUD mounted briefly when switching back to split-landscape so header & footer fade out
    // smoothly over 220ms instead of vanishing on frame 0 while the left split panel slides in over 420ms.
    const [isFullscreenHudMounted, setIsFullscreenHudMounted] = useState(!isSplitLandscape);
    useEffect(() => {
        if (!isSplitLandscape) {
            setIsFullscreenHudMounted(true);
            return undefined;
        }
        if (!isFullscreenHudMounted) {
            return undefined;
        }
        if (reduceMicroMotion || !isPresent) {
            setIsFullscreenHudMounted(false);
            return undefined;
        }
        const timer = window.setTimeout(() => {
            setIsFullscreenHudMounted(false);
        }, FULLSCREEN_HUD_EXIT_MS);
        return () => window.clearTimeout(timer);
    }, [isFullscreenHudMounted, isPresent, isSplitLandscape, reduceMicroMotion]);

    const showFullscreenHud = !isSplitLandscape || (isFullscreenHudMounted && !reduceMicroMotion && isPresent);
    const isFullscreenHudExiting = isSplitLandscape && showFullscreenHud;
    const isFullscreenHudInteractive = !isFullscreenHudExiting;

    const rawArtwork = coverUrl || (currentSong ? getSongCoverUrl(currentSong) : '') || '';
    const largeArtwork = rawArtwork ? getSizedCoverUrl(rawArtwork, LARGE_ARTWORK_PX) : '';
    const headerArtwork = rawArtwork ? getSizedCoverUrl(rawArtwork, HEADER_ARTWORK_PX) : '';
    const artistLabel = currentSong ? (getSongArtistLabel(currentSong) || t('player.unknownArtist')) : '';
    const albumLabel = currentSong ? getSongAlbumLabel(currentSong) : '';
    const safeDuration = Number.isFinite(duration) && duration > 0
        ? duration
        : Math.max(0, (currentSong?.durationMs ?? 0) / 1000);
    const isPhonePortrait = !viewport.isTablet && !viewport.isLandscape;
    const isPhoneLandscape = !viewport.isTablet && viewport.isLandscape;
    const isCompactLandscapeSheet = isPhoneLandscape || viewport.height <= 480;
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

    // Semantic surface classes shared across dark and daylight themes (defined in android.css).
    const likeDisabledClass = 'android-hud-tile is-disabled cursor-not-allowed';
    const likeNeutralClass = 'android-hud-tile active:scale-95';
    const cloudLikedClass = 'android-hud-tile is-liked-cloud active:scale-95';
    const localLikedClass = 'android-hud-tile is-liked-local active:scale-95';

    // Elapsed — thin track — remaining on one row; the thumb's own position is drawn at the exact value the
    // invisible range input maps to (see .android-scrubber in android.css), so what is touched is what moves.
    const renderScrubber = (compact = false) => (
        <AndroidScrubber
            currentTime={currentTime}
            safeDuration={safeDuration}
            onSeek={onSeek}
            seekLabel={t('android.actions.seekProgress')}
            compact={compact}
            isDaylight={isDaylight}
        />
    );

    const resolveLikeShapeClass = (layout: 'full-width' | 'pill' | 'landscape-pill'): string => {
        if (layout === 'full-width') return 'w-full min-w-0 rounded-xl px-2.5 text-xs';
        if (layout === 'landscape-pill') return 'shrink-0 whitespace-nowrap rounded-xl px-2.5 text-[11px]';
        return 'shrink-0 rounded-full px-3.5 text-xs';
    };

    const renderCloudLikeButton = (isActiveSurface: boolean, layout: 'full-width' | 'pill' | 'landscape-pill') => (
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
            className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 border font-medium transition-colors ${resolveLikeShapeClass(layout)} ${
                dualLikes.cloud.disabled
                    ? likeDisabledClass
                    : effectiveCloudLiked
                        ? cloudLikedClass
                        : likeNeutralClass
            }`}
        >
            <Heart size={15} fill={effectiveCloudLiked ? 'currentColor' : 'none'} className="shrink-0" />
            <span className={layout === 'landscape-pill' ? 'whitespace-nowrap' : 'truncate'}>{cloudLikeLabel}</span>
            {cloudShortStatus && layout !== 'landscape-pill' && (
                <span className="min-w-0 truncate text-[10px] opacity-75">· {cloudShortStatus}</span>
            )}
        </button>
    );

    const renderLocalLikeButton = (isActiveSurface: boolean, layout: 'full-width' | 'pill' | 'landscape-pill') => (
        <button
            type="button"
            onClick={handleLocalLikeClick}
            disabled={dualLikes.local.disabled}
            data-testid={isActiveSurface ? 'android-local-like-btn' : undefined}
            data-like-scope="local"
            aria-pressed={effectiveLocalLiked}
            aria-label={localLikeLabel}
            title={localLikeLabel}
            className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 border font-medium transition-colors ${resolveLikeShapeClass(layout)} ${
                dualLikes.local.disabled
                    ? likeDisabledClass
                    : effectiveLocalLiked
                        ? localLikedClass
                        : likeNeutralClass
            }`}
        >
            <FolderHeart size={15} className="shrink-0" />
            <span className={layout === 'landscape-pill' ? 'whitespace-nowrap' : 'truncate'}>{localLikeLabel}</span>
        </button>
    );

    const renderAddToPlaylistButton = (isActiveSurface: boolean, layout: 'full-width' | 'pill' | 'landscape-pill') => (
        <button
            type="button"
            onClick={handleAddCurrentToPlaylist}
            disabled={!canAddCurrentToPlaylist}
            data-testid={isActiveSurface ? 'android-add-to-playlist-btn' : undefined}
            aria-label={addToPlaylistLabel}
            title={addToPlaylistLabel}
            className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 border font-medium transition-colors ${resolveLikeShapeClass(layout)} ${
                !canAddCurrentToPlaylist
                    ? likeDisabledClass
                    : likeNeutralClass
            }`}
        >
            <ListPlus size={15} className="shrink-0" />
            <span className={layout === 'landscape-pill' ? 'whitespace-nowrap' : 'truncate'}>{addToPlaylistLabel}</span>
        </button>
    );

    const renderPrimarySaveButton = (isActiveSurface: boolean, layout: 'full-width' | 'pill' | 'landscape-pill') => {
        if (replaceCloudWithPlaylistAction) {
            return canAddCurrentToPlaylist ? renderAddToPlaylistButton(isActiveSurface, layout) : null;
        }
        return renderCloudLikeButton(isActiveSurface, layout);
    };

    const renderDualLikeRow = (mode: 'phone-portrait' | 'tablet', isActiveSurface: boolean) => {
        const buttonLayout = mode === 'phone-portrait' ? 'full-width' : 'pill';
        const primaryButton = renderPrimarySaveButton(isActiveSurface, buttonLayout);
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
                {renderLocalLikeButton(isActiveSurface, buttonLayout)}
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

        const LoopIcon = loopModeIcon(loopMode);
        const loopLabel = t(`player.${loopModeLabelName(loopMode)}`);

        return (
            <div className={isCompactLandscape ? 'flex shrink-0 items-center gap-1' : 'flex w-full items-center justify-between gap-2'}>
                <button
                    type="button"
                    onClick={onToggleLoop}
                    aria-label={loopLabel}
                    aria-pressed={loopMode !== 'off'}
                    title={loopLabel}
                    className={`android-touch-target android-hud-transport-btn${loopMode === 'off' ? ' is-muted' : ''} flex items-center justify-center rounded-full transition-colors active:scale-90`}
                >
                    <LoopIcon size={21} />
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
                    aria-label={isPlaying ? t('player.pause') : t('player.play')}
                    className={`flex items-center justify-center rounded-full transition-transform active:scale-95 ${playSurfaceClass} ${playButtonClass}`}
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
                    aria-haspopup="dialog"
                    aria-expanded={isQueueSheetOpen}
                    className={`android-touch-target android-hud-transport-btn${isQueueSheetOpen ? '' : ' is-subtle'} flex items-center justify-center rounded-full transition-colors active:scale-90`}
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
            const tileNeutral = 'android-hud-tile';
            const tileActive = 'android-hud-tile is-warning-active';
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
                        aria-haspopup="dialog"
                        aria-expanded={isStylePickerOpen}
                        className={`${tileBase} ${tileNeutral}`}
                    >
                        <Sparkles size={18} className="shrink-0" />
                        <span className={tileLabelClass}>{t('android.actions.lyricStyle')}</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => setQualityPickerOpen(true)}
                        data-testid={isActiveSurface ? 'android-quality-btn' : undefined}
                        aria-haspopup="dialog"
                        aria-expanded={isQualityPickerOpen}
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
                        className={`${tileBase} ${keepScreenOn ? tileActive : tileNeutral}`}
                    >
                        <Sun size={18} className="shrink-0" />
                        <span className={tileLabelClass}>{t('android.actions.keepScreenOn')}</span>
                    </button>
                </div>
            );
        }

        if (mode === 'phone-landscape') {
            const pillBase = 'inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 text-[11px] font-medium transition-colors active:scale-95';
            const pillNeutral = 'android-hud-tile';
            const pillActive = 'android-hud-tile is-warning-active';
            return (
                <div
                    data-testid={isActiveSurface ? 'android-player-bottom-actions' : undefined}
                    className="android-landscape-actions-strip flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto"
                >
                    {renderPrimarySaveButton(isActiveSurface, 'landscape-pill')}
                    {renderLocalLikeButton(isActiveSurface, 'landscape-pill')}
                    {onOpenLattice && (
                        <button
                            type="button"
                            onClick={onOpenLattice}
                            data-testid={isActiveSurface ? 'android-player-lattice-btn' : undefined}
                            className={`${pillBase} ${pillNeutral}`}
                        >
                            <LayoutGrid size={15} className="shrink-0" />
                            <span>{t('home.lattice')}</span>
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => setStylePickerOpen(true)}
                        data-testid={isActiveSurface ? 'android-lyric-style-btn' : undefined}
                        aria-haspopup="dialog"
                        aria-expanded={isStylePickerOpen}
                        className={`${pillBase} ${pillNeutral}`}
                    >
                        <Sparkles size={15} className="shrink-0" />
                        <span>{t('android.actions.lyricStyle')}</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setQualityPickerOpen(true)}
                        data-testid={isActiveSurface ? 'android-quality-btn' : undefined}
                        aria-haspopup="dialog"
                        aria-expanded={isQualityPickerOpen}
                        className={`${pillBase} ${pillNeutral}`}
                    >
                        <SlidersHorizontal size={15} className="shrink-0" />
                        <span>{t('android.actions.quality')}</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setKeepScreenOn(!keepScreenOn)}
                        data-testid={isActiveSurface ? 'android-keep-screen-on-btn' : undefined}
                        aria-pressed={keepScreenOn}
                        className={`${pillBase} ${keepScreenOn ? pillActive : pillNeutral}`}
                    >
                        <Sun size={15} className="shrink-0" />
                        <span>{t('android.actions.keepScreenOn')}</span>
                    </button>
                </div>
            );
        }

        // Tablet fullscreen and tablet split-stage use a single-row equal-width frameless transparent dock (1A).
        const dockItemBase = 'flex min-h-[48px] min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-1 py-1.5 text-[10.5px] font-medium leading-tight transition-colors active:scale-95';
        const dockItemNeutral = 'android-dock-item';
        const dockItemActive = 'android-dock-item is-active';
        const stageToggleLabel = isSplitLandscape ? t('android.actions.fullscreenLyrics') : t('android.actions.splitStage');

        return (
            /* 主人已定稿 1A，禁止改版：无底框透明图文工具栏 */
            <div
                data-testid={isActiveSurface ? 'android-player-bottom-actions' : undefined}
                className="android-utility-dock grid w-full grid-flow-col auto-cols-fr items-center gap-1 rounded-2xl p-1"
            >
                {onOpenLattice && (
                    <button
                        type="button"
                        onClick={onOpenLattice}
                        data-testid={isActiveSurface ? 'android-player-lattice-btn' : undefined}
                        title={t('home.lattice')}
                        aria-label={t('home.lattice')}
                        className={`${dockItemBase} ${dockItemNeutral}`}
                    >
                        <LayoutGrid size={16} className="shrink-0" />
                        <span className="w-full truncate text-center">{t('home.lattice')}</span>
                    </button>
                )}

                {canSplitLandscape && (
                    <button
                        type="button"
                        onClick={() => toggleStageStyle(isSplitLandscape)}
                        data-testid={isActiveSurface ? 'android-stage-mode-toggle' : undefined}
                        title={stageToggleLabel}
                        aria-label={stageToggleLabel}
                        className={`${dockItemBase} ${dockItemNeutral}`}
                    >
                        {isSplitLandscape ? <Maximize2 size={16} className="shrink-0" /> : <Columns2 size={16} className="shrink-0" />}
                        <span className="w-full truncate text-center">{stageToggleLabel}</span>
                    </button>
                )}

                <button
                    type="button"
                    onClick={() => setStylePickerOpen(true)}
                    data-testid={isActiveSurface ? 'android-lyric-style-btn' : undefined}
                    title={t('android.actions.lyricStyle')}
                    aria-label={t('android.actions.lyricStyle')}
                    aria-haspopup="dialog"
                    aria-expanded={isStylePickerOpen}
                    className={`${dockItemBase} ${dockItemNeutral}`}
                >
                    <Sparkles size={16} className="shrink-0" />
                    <span className="w-full truncate text-center">{t('android.actions.lyricStyle')}</span>
                </button>

                <button
                    type="button"
                    onClick={() => setQualityPickerOpen(true)}
                    data-testid={isActiveSurface ? 'android-quality-btn' : undefined}
                    title={t('android.actions.quality')}
                    aria-label={t('android.actions.quality')}
                    aria-haspopup="dialog"
                    aria-expanded={isQualityPickerOpen}
                    className={`${dockItemBase} ${dockItemNeutral}`}
                >
                    <SlidersHorizontal size={16} className="shrink-0" />
                    <span className="w-full truncate text-center">{t('android.actions.quality')}</span>
                </button>

                <button
                    type="button"
                    onClick={() => setKeepScreenOn(!keepScreenOn)}
                    data-testid={isActiveSurface ? 'android-keep-screen-on-btn' : undefined}
                    aria-pressed={keepScreenOn}
                    title={t('android.actions.keepScreenOn')}
                    aria-label={t('android.actions.keepScreenOn')}
                    className={`${dockItemBase} ${keepScreenOn ? dockItemActive : dockItemNeutral}`}
                >
                    <Sun size={16} className="shrink-0" />
                    <span className="w-full truncate text-center">{t('android.actions.keepScreenOn')}</span>
                </button>
            </div>
        );
    };

    const renderStyleGroup = (title: string, styles: ReadonlyArray<{ mode: VisualizerMode; label: string }>) => (
        <div className="space-y-2">
            <div className="android-dialog-subtle text-xs font-semibold tracking-wide">{title}</div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {styles.map(style => {
                    const active = style.mode === visualizerMode;
                    return (
                        <button
                            key={style.mode}
                            type="button"
                            aria-pressed={active}
                            onClick={() => {
                                onVisualizerModeChange(style.mode);
                                setStylePickerOpen(false);
                            }}
                            className={`android-touch-target android-sheet-option rounded-[14px] border px-3 py-2.5 text-sm font-medium transition-[transform,background-color,border-color] active:scale-95 ${
                                active ? 'is-active' : ''
                            }`}
                        >
                            {style.label}
                        </button>
                    );
                })}
            </div>
        </div>
    );

    const hasThemeSection = Boolean(onGenerateTheme || onOpenThemePark || onSelectThemeMode);
    const showClassicSplitFocusToggle = canSplitLandscape && visualizerMode === 'classic';
    const useDualColumnStyleSheet = isCompactLandscapeSheet && hasThemeSection;

    const renderClassicSplitFocusToggle = () => (
        <div
            data-testid="android-classic-split-focus-section"
            className="android-dialog-section rounded-[14px] border p-3"
        >
            <button
                type="button"
                role="switch"
                aria-checked={classicSplitFocusListEnabled}
                aria-pressed={classicSplitFocusListEnabled}
                data-testid="android-classic-split-focus-toggle"
                onClick={() => setClassicSplitFocusListEnabled(!classicSplitFocusListEnabled)}
                className={`android-touch-target android-sheet-option flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition-[transform,background-color,border-color] active:scale-[0.99] ${
                    classicSplitFocusListEnabled ? 'is-active' : ''
                }`}
            >
                <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">
                        {t('android.playback.classicSplitFocusList')}
                    </div>
                    <p className="android-dialog-subtle mt-0.5 text-xs leading-snug">
                        {t('android.playback.classicSplitFocusListDesc')}
                    </p>
                </div>
                <span
                    aria-hidden="true"
                    className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                        classicSplitFocusListEnabled ? 'bg-sky-500 justify-end' : 'bg-zinc-500/40 justify-start'
                    }`}
                >
                    <span className="h-5 w-5 rounded-full bg-white shadow-sm" />
                </span>
            </button>
        </div>
    );

    const renderThemeSection = (compact = false) => (
        <div
            data-testid="android-player-theme-section"
            className={`android-dialog-section rounded-[14px] border ${compact ? 'space-y-2 p-2.5' : 'space-y-2.5 p-3.5'}`}
        >
            <div className="flex items-center justify-between gap-2">
                <span className="android-dialog-subtle inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide">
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
                        className="android-dialog-secondary-btn inline-flex min-h-[44px] items-center rounded-xl border px-3 text-xs font-medium"
                    >
                        {t('options.settingsPageAi')}
                    </button>
                )}
            </div>
            {onSelectThemeMode && (
                <div className="grid grid-cols-3 gap-1.5">
                    {([
                        { id: 'default', label: t('options.themePresetsDefault'), disabled: false },
                        { id: 'ai', label: t('ui.aiTheme'), disabled: !hasAiTheme },
                        { id: 'custom', label: t('options.customTheme'), disabled: !hasCustomTheme },
                    ] as const).map(item => (
                        <button
                            key={item.id}
                            type="button"
                            disabled={item.disabled}
                            aria-pressed={bgMode === item.id}
                            onClick={() => onSelectThemeMode(item.id)}
                            className={`android-sheet-option min-h-[44px] rounded-xl border px-2 text-xs font-medium transition-[transform,background-color,border-color] active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 ${
                                bgMode === item.id ? 'is-active' : ''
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
                        className="android-dialog-primary-btn inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-semibold transition-transform active:scale-95 disabled:opacity-50"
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
                        className="android-dialog-secondary-btn inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-medium active:scale-95"
                    >
                        <Palette size={14} />
                        <span className="truncate">{t('options.openThemePark')}</span>
                    </button>
                )}
            </div>
        </div>
    );

    return (
        <div
            className={`android-player-overlay pointer-events-none fixed inset-0 z-[75]${isDaylight ? ' is-daylight' : ''}${!isPresent ? ' android-player-exiting' : ''}`}
            data-testid="android-player-overlay"
            data-daylight={isDaylight ? 'true' : 'false'}
            data-exiting={!isPresent ? 'true' : undefined}
            inert={!isPresent || undefined}
        >
            {/* Fullscreen Lyrics HUD (default on phone portrait/landscape & tablet portrait). Fades in when entering
                fullscreen and fades out smoothly over 220ms (immediately inert & pointer-events-none) when returning
                to split-landscape so it dovetails with the 420ms split-panel slide-in. */}
            {showFullscreenHud && (
                <>
                    <header
                        data-testid="android-player-header"
                        data-hud-exiting={isFullscreenHudExiting ? 'true' : 'false'}
                        inert={isFullscreenHudExiting || undefined}
                        aria-hidden={isFullscreenHudExiting || undefined}
                        className={`android-surface-tokens android-fullscreen-hud${isDaylight ? ' is-daylight' : ''} ${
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
                                            {currentSong?.name ?? ''}
                                        </div>
                                        <div
                                            data-testid="android-fullscreen-track-artist"
                                            className={`android-hud-track-artist truncate leading-snug transition-[font-size] duration-300 ease-out ${trackInfoLayout.artistClass}`}
                                        >
                                            {artistLabel}
                                        </div>
                                    </div>
                                </div>
                            );
                        })()}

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
                        className={`android-surface-tokens android-fullscreen-hud${isDaylight ? ' is-daylight' : ''} ${
                            isFullscreenHudExiting ? 'android-hud-out pointer-events-none' : `android-hud-in ${hudFade(hudVisible)}`
                        } android-hud-scrim-bottom fixed inset-x-0 bottom-0 z-10 transition-opacity duration-300 ${
                            isPhoneLandscape ? 'pt-1.5' : 'pt-10'
                        }`}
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
                                {renderDualLikeRow('tablet', isFullscreenHudInteractive)}
                                <div className="mx-auto w-full max-w-[520px] space-y-1.5">
                                    {renderScrubber(false)}
                                    {renderTransportRow('tablet', isFullscreenHudInteractive)}
                                </div>
                                <div className="pt-0.5">{renderActionBar('tablet', isFullscreenHudInteractive)}</div>
                            </div>
                        ) : isPhoneLandscape ? (
                            <div className="w-full space-y-0.5">
                                {renderScrubber(true)}
                                <div className="relative z-20 flex w-full items-center gap-3">
                                    {renderTransportRow('phone-landscape', isFullscreenHudInteractive)}
                                    {renderActionBar('phone-landscape', isFullscreenHudInteractive)}
                                </div>
                            </div>
                        ) : (
                            <div className="w-full space-y-2.5">
                                {renderDualLikeRow('phone-portrait', isFullscreenHudInteractive)}
                                <div className="space-y-1.5">
                                    {renderScrubber(false)}
                                    {renderTransportRow('phone-portrait', isFullscreenHudInteractive)}
                                </div>
                                <div className="pt-1">{renderActionBar('phone-portrait', isFullscreenHudInteractive)}</div>
                            </div>
                        )}
                    </footer>
                </>
            )}

            {/* Split Stage — Tablet Landscape Left 42% panel. Always mounted: it slides in and out on the compositor
                (transform), in step with the lyric surface's own geometry transition. Floats directly over the
                unified 100% full-bleed visualizer canvas with zero 42% veil seam (dark & daylight aware). */}
            <aside
                data-testid="android-split-stage-left"
                data-compact-split={isCompactSplitHeight ? 'true' : 'false'}
                data-split-idle={splitIdleHidden ? 'true' : 'false'}
                inert={!isSplitLandscape || splitIdleHidden}
                aria-hidden={!isSplitLandscape || splitIdleHidden ? true : undefined}
                className={`android-surface-tokens android-split-panel${isDaylight ? ' is-daylight' : ''} fixed inset-y-0 left-0 z-10 flex w-[42%] flex-col overflow-hidden px-7 ${isSplitLandscape ? 'is-on' : ''}${splitIdleHidden ? ' is-idle-hidden' : ''}`}
                style={{
                    paddingTop: isCompactSplitHeight
                        ? 'calc(var(--folia-safe-top) + 8px)'
                        : 'calc(var(--folia-safe-top) + 14px)',
                    paddingBottom: isCompactSplitHeight
                        ? 'calc(var(--folia-safe-bottom) + 10px)'
                        : 'calc(var(--folia-safe-bottom) + 16px)',
                    paddingLeft: 'calc(var(--folia-safe-left) + 24px)',
                }}
            >
                <div
                    ref={splitTopBarRef}
                    data-testid="android-split-top-bar"
                    className="pointer-events-auto relative z-10 flex shrink-0 items-center justify-between gap-2"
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

                {/* Unified centered vertical rhythm stack: keeps cover, metadata, likes, scrubber, transport & dock cohesive; switches to compact top-aligned scroll stack below 720px height. */}
                <div
                    className={
                        isCompactSplitHeight
                            ? 'android-scroll relative z-10 flex min-h-0 flex-1 flex-col items-center justify-start overflow-y-auto py-1.5'
                            : 'relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center py-2'
                    }
                >
                    <div
                        className={
                            isCompactSplitHeight
                                ? 'relative aspect-square shrink-0 w-[min(clamp(136px,22vw,240px),32vh)] max-w-full'
                                : 'relative aspect-square w-[min(clamp(280px,34vw,400px),41vh)] max-w-full'
                        }
                    >
                        <div className="android-cover-frame relative h-full w-full overflow-hidden rounded-[26px] border">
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

                    <div className={`${isCompactSplitHeight ? 'mt-2' : 'mt-4'} w-full max-w-[420px] text-center`}>
                        <h2 className="android-split-readable-text truncate text-xl font-bold tracking-tight sm:text-2xl">
                            {currentSong?.name ?? 'Folia'}
                        </h2>
                        <p className="android-player-subtitle android-split-readable-text mt-1 truncate text-sm sm:text-[15px]">
                            {artistLabel}{albumLabel ? ` · ${albumLabel}` : ''}
                        </p>
                    </div>

                    <div
                        ref={splitLikeRowRef}
                        data-testid="android-split-like-row"
                        className={`${isCompactSplitHeight ? 'mt-2' : 'mt-3'} pointer-events-auto w-full max-w-[420px]`}
                    >
                        {renderDualLikeRow('tablet', isSplitLandscape)}
                    </div>

                    <div
                        ref={splitTransportRef}
                        data-testid="android-split-transport"
                        className={`${isCompactSplitHeight ? 'mt-2 space-y-1.5' : 'mt-4 space-y-2'} pointer-events-auto w-full max-w-[420px]`}
                    >
                        {renderScrubber(isCompactSplitHeight)}
                        {renderTransportRow('tablet', isSplitLandscape)}
                    </div>

                    <div
                        ref={splitActionBarRef}
                        data-testid="android-split-action-bar"
                        className={`pointer-events-auto ${isCompactSplitHeight ? 'mt-2' : 'mt-4'} w-full max-w-[496px]`}
                    >
                        {renderActionBar('tablet', isSplitLandscape)}
                    </div>
                </div>
            </aside>

            {/* Lyric Style Quick-Switcher Sheet grouped by Mobile GPU Cost */}
            <AndroidPlayerBottomSheet
                isOpen={isStylePickerOpen}
                sheetKey="android-style-picker-sheet"
                testId="android-lyric-style-sheet"
                panelRef={styleSheetRef}
                titleId={styleSheetTitleId}
                title={t('android.actions.lyricStyle')}
                closeLabel={t('android.actions.close')}
                onClose={handleCloseStylePicker}
                isDaylight={isDaylight}
                isCompactLandscape={isCompactLandscapeSheet}
                reduceMicroMotion={reduceMicroMotion}
                maxWidthClass={useDualColumnStyleSheet ? 'max-w-2xl' : 'max-w-lg'}
            >
                {useDualColumnStyleSheet ? (
                    <div
                        data-testid="android-lyric-style-body"
                        data-layout="landscape-dual"
                        className="grid min-h-0 flex-1 grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)] gap-3 overflow-hidden"
                    >
                        <div className="android-scroll android-sheet-scroll-fade min-h-0 overflow-y-auto pr-1">
                            {renderThemeSection(true)}
                        </div>
                        <div className="android-scroll android-sheet-scroll-fade min-h-0 space-y-3 overflow-y-auto pr-1">
                            {showClassicSplitFocusToggle && renderClassicSplitFocusToggle()}
                            {renderStyleGroup(t('android.meta.styleLightweight'), lightweightStyles)}
                            {renderStyleGroup(t('android.meta.styleVisualEngine'), visualEngineStyles)}
                        </div>
                    </div>
                ) : (
                    <div
                        data-testid="android-lyric-style-body"
                        data-layout="stacked"
                        className="android-scroll android-sheet-scroll-fade min-h-0 flex-1 space-y-5 overflow-y-auto pr-1"
                    >
                        {hasThemeSection && renderThemeSection(false)}
                        {showClassicSplitFocusToggle && renderClassicSplitFocusToggle()}
                        {renderStyleGroup(t('android.meta.styleLightweight'), lightweightStyles)}
                        {renderStyleGroup(t('android.meta.styleVisualEngine'), visualEngineStyles)}
                    </div>
                )}
            </AndroidPlayerBottomSheet>

            {/* Audio Quality Picker Sheet */}
            <AndroidPlayerBottomSheet
                isOpen={isQualityPickerOpen}
                sheetKey="android-quality-picker-sheet"
                testId="android-quality-sheet"
                panelRef={qualitySheetRef}
                titleId={qualitySheetTitleId}
                title={
                    qualityPicker.providerLabel
                        ? `${t('android.actions.quality')} · ${qualityPicker.providerLabel}`
                        : t('android.actions.quality')
                }
                closeLabel={t('android.actions.close')}
                onClose={handleCloseQualityPicker}
                isDaylight={isDaylight}
                isCompactLandscape={isCompactLandscapeSheet}
                reduceMicroMotion={reduceMicroMotion}
                maxWidthClass="max-w-sm"
            >
                <div
                    className="android-scroll android-sheet-scroll-fade min-h-0 flex-1 space-y-2.5 overflow-y-auto"
                    data-testid="android-quality-options"
                >
                    {qualityPicker.options.length === 0 ? (
                        <p className="android-dialog-section android-dialog-subtle rounded-[14px] border px-4 py-3 text-sm">
                            {t('android.likes.nonOnlineShort')}
                        </p>
                    ) : qualityPicker.options.map(option => {
                        const active = option.id === qualityPicker.activeQuality;
                        return (
                            <button
                                key={option.id}
                                type="button"
                                aria-pressed={active}
                                data-testid={`android-quality-option-${option.id}`}
                                onClick={() => {
                                    onAudioQualityChange(option.id);
                                    setQualityPickerOpen(false);
                                }}
                                className={`android-touch-target android-sheet-option flex w-full items-center justify-between rounded-[14px] border px-4 py-3 text-sm font-medium transition-[transform,background-color,border-color] active:scale-[0.98] ${
                                    active ? 'is-active' : ''
                                }`}
                            >
                                <span>{t(option.labelKey)}</span>
                            </button>
                        );
                    })}
                </div>
            </AndroidPlayerBottomSheet>

            {/* Play Queue Drawer */}
            <AndroidPlayerBottomSheet
                isOpen={isQueueSheetOpen}
                sheetKey="android-queue-sheet"
                testId="android-queue-sheet"
                dragHandleTestId="android-queue-drag-handle"
                panelRef={queueSheetRef}
                titleId={queueSheetTitleId}
                title={`${t('android.actions.queue')} (${playQueue.length})`}
                closeLabel={t('android.actions.close')}
                onClose={handleCloseQueueSheet}
                isDaylight={isDaylight}
                isCompactLandscape={isCompactLandscapeSheet}
                reduceMicroMotion={reduceMicroMotion}
                maxWidthClass="max-w-lg"
            >
                <div className="min-h-0 flex-1 overflow-hidden">
                    {playQueue.length === 0 ? (
                        <div className="android-dialog-subtle py-12 text-center text-sm">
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
            </AndroidPlayerBottomSheet>
        </div>
    );
};

export const AndroidPlayerOverlay = React.memo(AndroidPlayerOverlayInner);

export default AndroidPlayerOverlay;
