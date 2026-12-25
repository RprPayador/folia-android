import React, { useMemo, useRef } from 'react';
import { motion, useTransform, type MotionValue } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import type { Line, SubtitleContentMode, Theme, Word } from '../../../types';
import { resolveThemeFontStack, resolveThemeFontWeight, resolveThemeTranslationFontStack } from '../../../utils/fontStacks';
import { resolveLyricTextDirection } from '../../../utils/lyrics/textDirection';
import { resolveLyricAlternateText } from '../../../utils/lyrics/alternateText';
import { colorWithAlpha } from '../../../utils/colorMix';
import { hasReadableLyricText } from '../runtime';
import './SplitStageFocusLyrics.css';

// src/components/visualizer/classic/SplitStageFocusLyrics.tsx
// Multi-line focus-scrolling lyric stage for Android tablet landscape split-stage, with structured intro preview.

const MAX_PASSED_LINES = 2;
const MAX_UPCOMING_LINES = 4;

export interface SplitStageFocusLyricsProps {
    currentTime: MotionValue<number>;
    lines: Line[];
    activeLine: Line | null;
    introPreviewLines: Line[];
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
    currentTime: MotionValue<number>;
    isLast: boolean;
}> = ({ word, currentTime, isLast }) => {
    const start = word.startTime;
    const end = Math.max(start + 0.08, word.endTime || start + 0.25);
    const opacity = useTransform(currentTime, [start - 0.04, start + 0.06, end], [0.46, 1, 1]);
    return (
        <motion.span className="inline-block whitespace-pre-wrap" style={{ opacity }}>
            {word.text}
            {!isLast && /[A-Za-z0-9]$/.test(word.text) ? ' ' : ''}
        </motion.span>
    );
};

/** Resolves the visual opacity for a line relative to the currently active line. */
const resolveFocusLineOpacity = (delta: number): number => {
    if (delta === 0) return 1;
    if (delta === 1) return 0.62;
    if (delta === 2) return 0.44;
    if (delta >= 3) return 0.34;
    return 0.35;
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
    introPreviewLines,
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
    const listRef = useRef<HTMLDivElement | null>(null);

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

    const activeReadableIndex = useMemo(() => {
        if (!activeLine) return -1;
        const exact = readableLines.indexOf(activeLine);
        if (exact >= 0) return exact;
        return readableLines.findIndex(
            line => line.startTime === activeLine.startTime && line.fullText === activeLine.fullText,
        );
    }, [activeLine, readableLines]);

    const visibleWindow = useMemo(() => {
        if (activeReadableIndex < 0) return [];
        const start = Math.max(0, activeReadableIndex - MAX_PASSED_LINES);
        const end = Math.min(readableLines.length, activeReadableIndex + 1 + MAX_UPCOMING_LINES);
        return readableLines.slice(start, end).map((line, offset) => ({
            line,
            delta: start + offset - activeReadableIndex,
            key: `${line.startTime}-${start + offset}`,
        }));
    }, [activeReadableIndex, readableLines]);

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
        onLyricLineSeek?.(startTime);
    };

    const hasActiveWindow = Boolean(activeLine && visibleWindow.length > 0);
    const hasIntroPreview = !hasActiveWindow && introPreviewLines.length > 0;

    return (
        <div
            data-testid="split-stage-focus-lyrics"
            className="split-stage-lyrics-mask pointer-events-none relative z-10 flex h-full w-full flex-col justify-center overflow-hidden"
            style={{
                '--split-stage-focus-ring': focusRingColor,
                paddingTop: 'calc(var(--folia-safe-top, 0px) + 40px)',
                paddingBottom: 'calc(var(--folia-safe-bottom, 0px) + 48px)',
                paddingLeft: 'clamp(28px, 4vw, 64px)',
                paddingRight: 'calc(var(--folia-safe-right, 0px) + clamp(28px, 4.5vw, 72px))',
            } as React.CSSProperties}
        >
            {hasActiveWindow ? (
                <div
                    ref={listRef}
                    role="list"
                    className="flex w-full max-w-[760px] flex-col gap-5"
                    style={{ transform: 'translate3d(0, -4vh, 0)' }}
                >
                    {visibleWindow.map(({ line, delta, key }) => {
                        const isActive = delta === 0;
                        const direction = resolveLyricTextDirection(line.fullText);
                        const opacity = resolveFocusLineOpacity(delta);
                        const inlineAlternate = isActive
                            ? resolveInlineAlternateText(line, hideTranslationSubtitle, showSubtitleTranslation, subtitleContentMode)
                            : null;
                        const hasTimedWords = isActive && line.words.length > 0;

                        return (
                            <div key={key} role="listitem" className="w-full">
                                <button
                                    type="button"
                                    data-split-lyric-line="true"
                                    data-lyric-state={isActive ? 'active' : delta < 0 ? 'passed' : 'upcoming'}
                                    aria-current={isActive ? 'true' : undefined}
                                    aria-label={line.fullText}
                                    dir={direction}
                                    onClick={event => handleLineClick(event, line.startTime)}
                                    onKeyDown={handleLineKeyDown}
                                    className={`split-stage-lyric-btn pointer-events-auto block w-full cursor-pointer border-0 bg-transparent p-0 leading-snug tracking-tight ${
                                        direction === 'rtl' ? 'text-right' : 'text-left'
                                    }`}
                                    style={{
                                        opacity,
                                        color: isActive ? primaryColor : secondaryColor,
                                        fontFamily,
                                        fontSize: isActive ? activeFontSize : upcomingFontSize,
                                        fontWeight: isActive ? activeFontWeight : secondaryFontWeight,
                                        textShadow: isActive ? activeTextShadow : undefined,
                                        transform: isActive ? 'translate3d(0, 0, 0) scale(1)' : 'translate3d(0, 0, 0) scale(0.985)',
                                        transformOrigin: direction === 'rtl' ? 'right center' : 'left center',
                                    }}
                                >
                                    <span className="block break-words">
                                        {hasTimedWords ? (
                                            line.words.map((word, wordIndex) => (
                                                <FocusActiveWord
                                                    key={`${word.startTime}-${wordIndex}`}
                                                    word={word}
                                                    currentTime={currentTime}
                                                    isLast={wordIndex === line.words.length - 1}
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
                                                opacity: 0.78,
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
                    className="flex w-full max-w-[760px] flex-col gap-6"
                    style={{ transform: 'translate3d(0, -6vh, 0)' }}
                >
                    <IntroBreathingDots color={accentColor} />
                    <div role="list" className="flex flex-col gap-4">
                        {introPreviewLines.map((line, index) => {
                            const direction = resolveLyricTextDirection(line.fullText);
                            const isLead = index === 0;
                            const introOpacity = isLead ? 0.92 : index === 1 ? 0.56 : 0.38;
                            return (
                                <div key={`${line.startTime}-${index}`} role="listitem" className="w-full">
                                    <button
                                        type="button"
                                        data-split-lyric-line="true"
                                        data-lyric-state="intro-preview"
                                        aria-label={line.fullText}
                                        dir={direction}
                                        onClick={event => handleLineClick(event, line.startTime)}
                                        onKeyDown={handleLineKeyDown}
                                        className={`split-stage-lyric-btn pointer-events-auto block w-full cursor-pointer border-0 bg-transparent p-0 leading-snug tracking-tight ${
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
                    className="flex w-full items-center justify-center text-center"
                >
                    <span
                        className="opacity-55"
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
