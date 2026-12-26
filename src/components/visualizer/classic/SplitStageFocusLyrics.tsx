import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion, useTransform, type MotionValue } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import type { Line, SubtitleContentMode, Theme, Word } from '../../../types';
import { resolveThemeFontStack, resolveThemeFontWeight, resolveThemeTranslationFontStack } from '../../../utils/fontStacks';
import { resolveLyricTextDirection } from '../../../utils/lyrics/textDirection';
import { resolveLyricAlternateText } from '../../../utils/lyrics/alternateText';
import { colorWithAlpha } from '../../../utils/colorMix';
import { hasReadableLyricText } from '../runtime';
import './SplitStageFocusLyrics.css';

// src/components/visualizer/classic/SplitStageFocusLyrics.tsx
// Continuous full-song focus-scrolling lyric rail for Android tablet landscape split-stage, with structured intro preview.

export const FOCUS_RAIL_IDLE_RESET_MS = 2500;
export const LONG_INTERLUDE_THRESHOLD_SECONDS = 4;
export const FOCUS_ANCHOR_VERTICAL_RATIO = 0.44;
export const FREE_BROWSE_OPACITY_FLOOR = 0.62;

const TOUCH_DRAG_THRESHOLD_PX = 4;
const FALLBACK_LINE_HEIGHT_PX = 64;
const RAIL_SCROLL_EVENT_OPTIONS: AddEventListenerOptions = { passive: false };

const CJK_OR_FULLWIDTH_CHAR = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7af]/;
const WESTERN_WORD_END = /[A-Za-z0-9\u00c0-\u024f\u0400-\u04ff,.;:!?)}\]"'”’…]$/;
const OPENING_BOUNDARY_END = /[([{"'“‘—–-]$/;
const CLOSING_PUNCTUATION_START = /^[,.;:!?)}\]”’…]/;
const CONTRACTION_SUFFIX_START = /^['’](?:s|t|m|re|ve|ll|d)(?:\b|$)/i;

export interface SplitStageFocusLyricsProps {
    currentTime: MotionValue<number>;
    lines: Line[];
    activeLine: Line | null;
    recentCompletedLine?: Line | null;
    introPreviewLines: Line[];
    introCountdownSeconds?: number | null;
    theme: Theme;
    subtitleTheme?: Theme;
    isDaylight?: boolean;
    showText?: boolean;
    lyricsFontScale?: number;
    upcomingFontSize: string;
    translationFontSize: string;
    hideTranslationSubtitle?: boolean;
    showSubtitleTranslation?: boolean;
    subtitleContentMode?: SubtitleContentMode;
    onLyricLineSeek?: (lyricTimeSec: number) => void;
}

const clampNumber = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** Determines whether a space should be inserted between two consecutive timed lyric words. */
export const shouldInsertSpaceAfterWord = (wordText: string, nextWordText?: string): boolean => {
    if (!wordText || !nextWordText) return false;
    if (/\s$/.test(wordText) || /^\s/.test(nextWordText)) return false;

    const lastChar = wordText.charAt(wordText.length - 1);
    const nextFirstChar = nextWordText.charAt(0);

    if (CJK_OR_FULLWIDTH_CHAR.test(lastChar) || CJK_OR_FULLWIDTH_CHAR.test(nextFirstChar)) {
        return false;
    }
    if (OPENING_BOUNDARY_END.test(wordText)) {
        // Keep opening brackets/quotes attached to the next word, except closing single/double quotes after a word.
        if (lastChar === '"' || lastChar === '\'') {
            if (wordText.length === 1) return false;
        } else {
            return false;
        }
    }
    if (CLOSING_PUNCTUATION_START.test(nextWordText) || CONTRACTION_SUFFIX_START.test(nextWordText)) {
        return false;
    }
    return WESTERN_WORD_END.test(wordText);
};

/** Resolves the layered visual opacity for a line relative to the focus anchor, with readability boost during free browsing. */
export const resolveFocusLineOpacity = (delta: number, isFreeBrowsing = false): number => {
    if (delta === 0) return 1;
    let baseOpacity: number;
    if (delta === 1) {
        baseOpacity = 0.58;
    } else if (delta === 2) {
        baseOpacity = 0.40;
    } else if (delta >= 3) {
        baseOpacity = 0.26;
    } else if (delta === -1) {
        baseOpacity = 0.42;
    } else {
        baseOpacity = 0.24;
    }
    return isFreeBrowsing ? Math.max(baseOpacity, FREE_BROWSE_OPACITY_FLOOR) : baseOpacity;
};

/** Computes the compositor translateY offset that aligns a line's vertical center to the stage's focus ratio. */
export const computeFocusTrackOffset = (
    stageHeight: number,
    lineOffsetTop: number,
    lineHeight: number,
    focusRatio = FOCUS_ANCHOR_VERTICAL_RATIO,
): number => {
    if (stageHeight <= 0) return 0;
    const focusY = stageHeight * focusRatio;
    const lineCenterY = lineOffsetTop + lineHeight / 2;
    return Math.round(focusY - lineCenterY);
};

/** Decides whether the stage should render the opening intro / long-interlude preview instead of the continuous track. */
export const shouldShowSplitStageIntroPreview = ({
    hasActiveLine,
    hasRecentCompletedLine,
    introPreviewCount,
    introCountdownSeconds,
}: {
    hasActiveLine: boolean;
    hasRecentCompletedLine: boolean;
    introPreviewCount: number;
    introCountdownSeconds?: number | null;
}): boolean => {
    if (hasActiveLine || introPreviewCount <= 0) {
        return false;
    }
    // Opening intro before any lyric has been sung.
    if (!hasRecentCompletedLine) {
        return true;
    }
    // Between sung lines, only switch to interlude dots when the upcoming gap meets the long-interlude threshold.
    return (
        typeof introCountdownSeconds === 'number'
        && Number.isFinite(introCountdownSeconds)
        && introCountdownSeconds >= LONG_INTERLUDE_THRESHOLD_SECONDS
    );
};

const findReadableLineIndex = (readableLines: readonly Line[], targetLine: Line | null | undefined): number => {
    if (!targetLine) return -1;
    const exact = readableLines.indexOf(targetLine);
    if (exact >= 0) return exact;
    return readableLines.findIndex(
        line => line.startTime === targetLine.startTime && line.fullText === targetLine.fullText,
    );
};

/** Three-dot breathing countdown indicator shown during song intros and long interludes. */
export const IntroBreathingDots: React.FC<{
    color: string;
    centered?: boolean;
}> = ({ color, centered = false }) => (
    <div
        data-testid="split-stage-intro-countdown"
        aria-hidden="true"
        className={`flex items-center gap-2.5 ${centered ? 'justify-center' : 'justify-start'}`}
    >
        {[0, 1, 2].map(dotIndex => (
            <span
                key={dotIndex}
                className="split-stage-intro-dot h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: color }}
            />
        ))}
    </div>
);

/** Single word inside the active focus line driven directly by the currentTime MotionValue (zero React frame updates). */
const FocusActiveWord: React.FC<{
    word: Word;
    nextWord?: Word;
    currentTime: MotionValue<number>;
    prefersReducedMotion: boolean;
}> = ({ word, nextWord, currentTime, prefersReducedMotion }) => {
    const start = word.startTime;
    const end = Math.max(start + 0.12, word.endTime || start + 0.28);
    const duration = end - start;
    const leadIn = Math.min(0.06, duration * 0.2);
    const mid = start + duration * 0.55;
    const opacity = useTransform(currentTime, [start - leadIn, start, mid, end], [0.42, 0.72, 0.94, 1]);
    const y = useTransform(currentTime, [start - leadIn, start + duration * 0.35, end], [0, -1.5, -0.5]);
    const appendSpace = shouldInsertSpaceAfterWord(word.text, nextWord?.text);

    return (
        <motion.span
            className="inline-block whitespace-pre-wrap"
            style={prefersReducedMotion ? { opacity } : { opacity, y }}
        >
            {word.text}
            {appendSpace ? ' ' : ''}
        </motion.span>
    );
};

/** Resolves alternate translation/romanization text for an active line respecting user subtitle preferences. */
const resolveInlineAlternateText = (
    line: Line,
    hideTranslationSubtitle: boolean,
    showSubtitleTranslation: boolean,
    subtitleContentMode?: SubtitleContentMode,
): string | null => {
    if (hideTranslationSubtitle || !showSubtitleTranslation || subtitleContentMode === 'none') {
        return null;
    }
    const mode = subtitleContentMode === 'romanization' ? 'romanization' : 'translation';
    const primary = resolveLyricAlternateText(line, mode);
    const fallback = primary ?? resolveLyricAlternateText(line, mode === 'translation' ? 'romanization' : 'translation');
    if (!fallback || !hasReadableLyricText(fallback) || fallback.trim() === line.fullText.trim()) {
        return null;
    }
    return fallback;
};

const SplitStageFocusLyrics: React.FC<SplitStageFocusLyricsProps> = ({
    currentTime,
    lines,
    activeLine,
    recentCompletedLine = null,
    introPreviewLines,
    introCountdownSeconds = null,
    theme,
    subtitleTheme,
    isDaylight = false,
    showText = true,
    lyricsFontScale = 1,
    upcomingFontSize,
    translationFontSize,
    hideTranslationSubtitle = false,
    showSubtitleTranslation = true,
    subtitleContentMode,
    onLyricLineSeek,
}) => {
    const { t } = useTranslation();
    const prefersReducedMotion = Boolean(useReducedMotion());
    const stageRef = useRef<HTMLDivElement | null>(null);
    const listRef = useRef<HTMLDivElement | null>(null);
    const lineItemRefs = useRef<Array<HTMLDivElement | null>>([]);
    const idleResetTimerRef = useRef<number | null>(null);
    const autoTrackYRef = useRef(0);
    const touchStartYRef = useRef<number | null>(null);
    const touchLastYRef = useRef<number | null>(null);
    const touchMovedRef = useRef(false);
    const suppressNextClickRef = useRef(false);

    const [autoTrackY, setAutoTrackY] = useState(0);
    const [browseTrackY, setBrowseTrackY] = useState<number | null>(null);
    const [isTouchDragging, setIsTouchDragging] = useState(false);

    const fontFamily = resolveThemeFontStack(theme);
    const activeFontWeight = resolveThemeFontWeight(theme, 700);
    const secondaryFontWeight = resolveThemeFontWeight(theme, 500);
    const translationFontFamily = resolveThemeTranslationFontStack(subtitleTheme ?? theme);
    const scale = Number.isFinite(lyricsFontScale) && lyricsFontScale > 0 ? lyricsFontScale : 1;
    const activeFontSize = `clamp(${(1.85 * scale).toFixed(3)}rem, ${(3.3 * scale).toFixed(3)}vw, ${(3.05 * scale).toFixed(3)}rem)`;
    const introLeadFontSize = `clamp(${(1.5 * scale).toFixed(3)}rem, ${(2.7 * scale).toFixed(3)}vw, ${(2.25 * scale).toFixed(3)}rem)`;

    const primaryColor = isDaylight ? (theme.primaryColor || '#18181b') : (theme.primaryColor || '#ffffff');
    const secondaryColor = isDaylight ? (theme.secondaryColor || '#3f3f46') : (theme.secondaryColor || '#e4e4e7');
    const accentColor = theme.accentColor || primaryColor;
    const activeTextShadow = isDaylight
        ? `0 2px 14px ${colorWithAlpha(theme.backgroundColor || '#ffffff', 0.35)}`
        : `0 0 32px ${colorWithAlpha(primaryColor, 0.2)}, 0 4px 18px rgba(8, 10, 22, 0.36)`;
    const focusRingColor = isDaylight ? 'rgba(24, 24, 27, 0.85)' : 'rgba(255, 255, 255, 0.9)';

    const readableLines = useMemo(
        () => lines.filter(line => hasReadableLyricText(line.fullText)),
        [lines],
    );

    const activeReadableIndex = useMemo(
        () => findReadableLineIndex(readableLines, activeLine),
        [activeLine, readableLines],
    );

    const recentCompletedReadableIndex = useMemo(
        () => findReadableLineIndex(readableLines, recentCompletedLine),
        [recentCompletedLine, readableLines],
    );

    const hasIntroPreview = shouldShowSplitStageIntroPreview({
        hasActiveLine: activeReadableIndex >= 0,
        hasRecentCompletedLine: recentCompletedReadableIndex >= 0,
        introPreviewCount: introPreviewLines.length,
        introCountdownSeconds,
    });

    const anchorReadableIndex = useMemo(() => {
        if (activeReadableIndex >= 0) return activeReadableIndex;
        if (recentCompletedReadableIndex >= 0) return recentCompletedReadableIndex;
        if (introPreviewLines.length > 0) {
            const firstUpcomingIndex = findReadableLineIndex(readableLines, introPreviewLines[0]);
            if (firstUpcomingIndex >= 0) return firstUpcomingIndex;
        }
        return readableLines.length > 0 ? 0 : -1;
    }, [activeReadableIndex, introPreviewLines, readableLines, recentCompletedReadableIndex]);

    const showContinuousTrack = !hasIntroPreview && readableLines.length > 0 && anchorReadableIndex >= 0;
    const isFreeBrowsing = browseTrackY !== null;

    const clearIdleResetTimer = useCallback(() => {
        if (idleResetTimerRef.current !== null) {
            window.clearTimeout(idleResetTimerRef.current);
            idleResetTimerRef.current = null;
        }
    }, []);

    const exitFreeBrowsing = useCallback(() => {
        clearIdleResetTimer();
        setBrowseTrackY(null);
        setIsTouchDragging(false);
    }, [clearIdleResetTimer]);

    const scheduleIdleSnapBack = useCallback(() => {
        clearIdleResetTimer();
        idleResetTimerRef.current = window.setTimeout(() => {
            idleResetTimerRef.current = null;
            setBrowseTrackY(null);
            setIsTouchDragging(false);
        }, FOCUS_RAIL_IDLE_RESET_MS);
    }, [clearIdleResetTimer]);

    const getBrowseBounds = useCallback((): { minY: number; maxY: number } => {
        const stageHeight = stageRef.current?.clientHeight ?? 0;
        const firstEl = lineItemRefs.current[0] ?? null;
        const lastEl = lineItemRefs.current[readableLines.length - 1] ?? null;

        if (stageHeight > 0 && firstEl && lastEl && (lastEl.offsetTop > 0 || lastEl.offsetHeight > 0)) {
            const maxY = computeFocusTrackOffset(stageHeight, firstEl.offsetTop, firstEl.offsetHeight);
            const minY = computeFocusTrackOffset(stageHeight, lastEl.offsetTop, lastEl.offsetHeight);
            return {
                minY: Math.min(minY, maxY),
                maxY: Math.max(minY, maxY),
            };
        }

        const fallbackSpan = Math.max(FALLBACK_LINE_HEIGHT_PX, readableLines.length * FALLBACK_LINE_HEIGHT_PX);
        return {
            minY: -fallbackSpan,
            maxY: fallbackSpan,
        };
    }, [readableLines.length]);

    const syncAutoTrackOffset = useCallback(() => {
        if (!showContinuousTrack || anchorReadableIndex < 0) return;
        const stageEl = stageRef.current;
        const anchorEl = lineItemRefs.current[anchorReadableIndex] ?? null;
        if (!stageEl || !anchorEl) return;

        const nextOffset = computeFocusTrackOffset(
            stageEl.clientHeight,
            anchorEl.offsetTop,
            anchorEl.offsetHeight,
        );
        autoTrackYRef.current = nextOffset;
        setAutoTrackY(prev => (prev === nextOffset ? prev : nextOffset));
    }, [anchorReadableIndex, showContinuousTrack]);

    useLayoutEffect(() => {
        syncAutoTrackOffset();
    }, [syncAutoTrackOffset, readableLines, scale, subtitleContentMode, showSubtitleTranslation, hideTranslationSubtitle]);

    useEffect(() => {
        if (!showContinuousTrack || typeof window === 'undefined') return undefined;
        const stageEl = stageRef.current;
        const handleResize = () => {
            syncAutoTrackOffset();
        };
        window.addEventListener('resize', handleResize);
        let resizeObserver: ResizeObserver | null = null;
        if (stageEl && typeof ResizeObserver !== 'undefined') {
            resizeObserver = new ResizeObserver(handleResize);
            resizeObserver.observe(stageEl);
        }
        return () => {
            window.removeEventListener('resize', handleResize);
            resizeObserver?.disconnect();
        };
    }, [showContinuousTrack, syncAutoTrackOffset]);

    // Exit free browsing immediately on song change.
    useEffect(() => {
        exitFreeBrowsing();
    }, [lines, exitFreeBrowsing]);

    // Clear timers on unmount.
    useEffect(() => {
        return () => {
            clearIdleResetTimer();
        };
    }, [clearIdleResetTimer]);

    const applyBrowseDelta = useCallback((deltaY: number) => {
        if (!showContinuousTrack || deltaY === 0) return;
        const { minY, maxY } = getBrowseBounds();
        setBrowseTrackY(current => {
            const baseY = current ?? autoTrackYRef.current;
            return Math.round(clampNumber(baseY - deltaY, minY, maxY));
        });
    }, [getBrowseBounds, showContinuousTrack]);

    const handleStageWheel = useCallback((event: WheelEvent) => {
        if (!showContinuousTrack) return;
        if (event.cancelable) {
            event.preventDefault();
        }
        event.stopPropagation();
        applyBrowseDelta(event.deltaY);
        scheduleIdleSnapBack();
    }, [applyBrowseDelta, scheduleIdleSnapBack, showContinuousTrack]);

    const handleStageTouchStart = useCallback((event: TouchEvent) => {
        if (!showContinuousTrack) return;
        event.stopPropagation();
        const startY = event.touches.length > 0 ? event.touches[0].clientY : null;
        touchStartYRef.current = startY;
        touchLastYRef.current = startY;
        touchMovedRef.current = false;
        suppressNextClickRef.current = false;
        clearIdleResetTimer();
    }, [clearIdleResetTimer, showContinuousTrack]);

    const handleStageTouchMove = useCallback((event: TouchEvent) => {
        if (!showContinuousTrack || touchLastYRef.current === null || touchStartYRef.current === null) {
            return;
        }
        event.stopPropagation();
        if (event.touches.length === 0) return;
        const nextY = event.touches[0].clientY;

        if (!touchMovedRef.current && Math.abs(touchStartYRef.current - nextY) < TOUCH_DRAG_THRESHOLD_PX) {
            return;
        }

        if (event.cancelable) {
            event.preventDefault();
        }
        const deltaY = touchLastYRef.current - nextY;
        touchLastYRef.current = nextY;
        touchMovedRef.current = true;
        suppressNextClickRef.current = true;
        setIsTouchDragging(true);
        applyBrowseDelta(deltaY);
    }, [applyBrowseDelta, showContinuousTrack]);

    const handleStageTouchEnd = useCallback(() => {
        touchStartYRef.current = null;
        touchLastYRef.current = null;
        setIsTouchDragging(false);
        if (touchMovedRef.current || browseTrackY !== null) {
            scheduleIdleSnapBack();
        }
        touchMovedRef.current = false;
    }, [browseTrackY, scheduleIdleSnapBack]);

    useEffect(() => {
        const stageEl = stageRef.current;
        if (!stageEl || !showContinuousTrack) return undefined;

        stageEl.addEventListener('wheel', handleStageWheel, RAIL_SCROLL_EVENT_OPTIONS);
        stageEl.addEventListener('touchstart', handleStageTouchStart, RAIL_SCROLL_EVENT_OPTIONS);
        stageEl.addEventListener('touchmove', handleStageTouchMove, RAIL_SCROLL_EVENT_OPTIONS);
        stageEl.addEventListener('touchend', handleStageTouchEnd, RAIL_SCROLL_EVENT_OPTIONS);
        stageEl.addEventListener('touchcancel', handleStageTouchEnd, RAIL_SCROLL_EVENT_OPTIONS);

        return () => {
            stageEl.removeEventListener('wheel', handleStageWheel, RAIL_SCROLL_EVENT_OPTIONS);
            stageEl.removeEventListener('touchstart', handleStageTouchStart, RAIL_SCROLL_EVENT_OPTIONS);
            stageEl.removeEventListener('touchmove', handleStageTouchMove, RAIL_SCROLL_EVENT_OPTIONS);
            stageEl.removeEventListener('touchend', handleStageTouchEnd, RAIL_SCROLL_EVENT_OPTIONS);
            stageEl.removeEventListener('touchcancel', handleStageTouchEnd, RAIL_SCROLL_EVENT_OPTIONS);
        };
    }, [
        handleStageTouchEnd,
        handleStageTouchMove,
        handleStageTouchStart,
        handleStageWheel,
        showContinuousTrack,
    ]);

    if (!showText) {
        return null;
    }

    const handleLineKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-split-lyric-line="true"]');
        if (!buttons || buttons.length === 0) return;
        const currentIndex = Array.from(buttons).indexOf(event.currentTarget);
        if (currentIndex < 0) return;
        event.preventDefault();
        const nextIndex = event.key === 'ArrowDown'
            ? Math.min(buttons.length - 1, currentIndex + 1)
            : Math.max(0, currentIndex - 1);
        buttons[nextIndex]?.focus();
    };

    const handleLineClick = (event: React.MouseEvent<HTMLButtonElement>, startTime: number) => {
        event.stopPropagation();
        if (suppressNextClickRef.current) {
            suppressNextClickRef.current = false;
            return;
        }
        exitFreeBrowsing();
        onLyricLineSeek?.(startTime);
    };

    const displayTrackY = browseTrackY ?? autoTrackY;
    const horizontalPaddingLeft = 'clamp(28px, 4vw, 64px)';
    const horizontalPaddingRight = 'calc(var(--folia-safe-right, 0px) + clamp(28px, 4.5vw, 72px))';

    return (
        <div
            ref={stageRef}
            data-testid="split-stage-focus-lyrics"
            data-free-browsing={isFreeBrowsing ? 'true' : 'false'}
            className="split-stage-lyrics-mask relative z-10 h-full w-full select-none overflow-hidden"
            style={{
                '--split-stage-focus-ring': focusRingColor,
                paddingLeft: horizontalPaddingLeft,
                paddingRight: horizontalPaddingRight,
                touchAction: 'none',
                userSelect: 'none',
                WebkitUserSelect: 'none',
            } as React.CSSProperties}
        >
            {showContinuousTrack ? (
                <div
                    ref={listRef}
                    role="list"
                    data-testid="split-stage-lyrics-track"
                    className={`split-stage-lyrics-track flex w-full max-w-[760px] flex-col gap-5 ${
                        isTouchDragging ? 'split-stage-lyrics-track--dragging' : ''
                    }`}
                    style={{ transform: `translate3d(0, ${displayTrackY}px, 0)` }}
                >
                    {readableLines.map((line, index) => {
                        const delta = index - anchorReadableIndex;
                        const isFocusedAnchor = delta === 0;
                        const isLiveActive = index === activeReadableIndex;
                        const direction = resolveLyricTextDirection(line.fullText);
                        const opacity = resolveFocusLineOpacity(delta, isFreeBrowsing);
                        const inlineAlternate = isFocusedAnchor
                            ? resolveInlineAlternateText(line, hideTranslationSubtitle, showSubtitleTranslation, subtitleContentMode)
                            : null;
                        const hasTimedWords = isLiveActive && line.words.length > 0;

                        return (
                            <div
                                key={`${line.startTime}-${index}`}
                                ref={el => {
                                    lineItemRefs.current[index] = el;
                                }}
                                role="listitem"
                                className="w-full"
                            >
                                <button
                                    type="button"
                                    data-split-lyric-line="true"
                                    data-lyric-state={isFocusedAnchor ? 'active' : delta < 0 ? 'passed' : 'upcoming'}
                                    aria-current={isLiveActive ? 'true' : undefined}
                                    dir={direction}
                                    onClick={event => handleLineClick(event, line.startTime)}
                                    onKeyDown={handleLineKeyDown}
                                    className={`split-stage-lyric-btn block w-full cursor-pointer border-0 bg-transparent p-0 leading-snug tracking-tight ${
                                        direction === 'rtl' ? 'text-right' : 'text-left'
                                    }`}
                                    style={{
                                        opacity,
                                        color: isFocusedAnchor ? primaryColor : secondaryColor,
                                        fontFamily,
                                        fontSize: isFocusedAnchor ? activeFontSize : upcomingFontSize,
                                        fontWeight: isFocusedAnchor ? activeFontWeight : secondaryFontWeight,
                                        textShadow: isFocusedAnchor ? activeTextShadow : undefined,
                                        transform: isFocusedAnchor ? 'translate3d(0, 0, 0) scale(1)' : 'translate3d(0, 0, 0) scale(0.985)',
                                        transformOrigin: direction === 'rtl' ? 'right center' : 'left center',
                                    }}
                                >
                                    <span className="block break-words">
                                        {hasTimedWords ? (
                                            line.words.map((word, wordIndex) => (
                                                <FocusActiveWord
                                                    key={`${word.startTime}-${wordIndex}`}
                                                    word={word}
                                                    nextWord={line.words[wordIndex + 1]}
                                                    currentTime={currentTime}
                                                    prefersReducedMotion={prefersReducedMotion}
                                                />
                                            ))
                                        ) : (
                                            line.fullText
                                        )}
                                    </span>
                                    {inlineAlternate && (
                                        <span
                                            data-testid="split-stage-active-translation"
                                            className="mt-2 block break-words leading-relaxed"
                                            style={{
                                                color: secondaryColor,
                                                opacity: 0.88,
                                                fontFamily: translationFontFamily,
                                                fontSize: translationFontSize,
                                                fontWeight: resolveThemeFontWeight(subtitleTheme ?? theme, 400),
                                            }}
                                        >
                                            {inlineAlternate}
                                        </span>
                                    )}
                                </button>
                            </div>
                        );
                    })}
                </div>
            ) : hasIntroPreview ? (
                <div
                    ref={listRef}
                    data-testid="split-stage-intro-preview"
                    className="absolute flex max-w-[760px] flex-col gap-6"
                    style={{
                        top: `${Math.round(FOCUS_ANCHOR_VERTICAL_RATIO * 100)}%`,
                        left: horizontalPaddingLeft,
                        right: horizontalPaddingRight,
                        transform: 'translate3d(0, -50%, 0)',
                    }}
                >
                    <IntroBreathingDots color={accentColor} />
                    <div role="list" className="flex flex-col gap-4">
                        {introPreviewLines.map((line, index) => {
                            const direction = resolveLyricTextDirection(line.fullText);
                            const isLead = index === 0;
                            const introOpacity = isLead ? 0.92 : index === 1 ? 0.88 : 0.82;
                            return (
                                <div key={`${line.startTime}-${index}`} role="listitem" className="w-full">
                                    <button
                                        type="button"
                                        data-split-lyric-line="true"
                                        data-lyric-state="intro-preview"
                                        dir={direction}
                                        onClick={event => handleLineClick(event, line.startTime)}
                                        onKeyDown={handleLineKeyDown}
                                        className={`split-stage-lyric-btn block w-full cursor-pointer border-0 bg-transparent p-0 leading-snug tracking-tight ${
                                            direction === 'rtl' ? 'text-right' : 'text-left'
                                        }`}
                                        style={{
                                            opacity: introOpacity,
                                            color: isLead ? primaryColor : secondaryColor,
                                            fontFamily,
                                            fontSize: isLead ? introLeadFontSize : upcomingFontSize,
                                            fontWeight: isLead ? activeFontWeight : secondaryFontWeight,
                                            textShadow: isLead ? activeTextShadow : undefined,
                                        }}
                                    >
                                        <span className="block break-words">{line.fullText}</span>
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                </div>
            ) : (
                <div
                    data-testid="split-stage-waiting-fallback"
                    className="flex h-full w-full items-center justify-center text-center"
                >
                    <span
                        className="opacity-85"
                        style={{
                            color: secondaryColor,
                            fontFamily,
                            fontSize: upcomingFontSize,
                            fontWeight: secondaryFontWeight,
                        }}
                    >
                        {t('ui.waitingForMusic')}
                    </span>
                </div>
            )}
        </div>
    );
};

export default SplitStageFocusLyrics;
