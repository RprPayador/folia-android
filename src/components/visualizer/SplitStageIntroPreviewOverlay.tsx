import React, { useEffect, useState } from 'react';
import { motion, useMotionValueEvent, type MotionValue } from 'framer-motion';
import type { Line, Theme } from '../../types';
import { colorWithAlpha } from '../../utils/colorMix';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../../utils/fontStacks';
import { getLineRenderEndTime } from '../../utils/lyrics/renderHints';
import { resolveLyricTextDirection } from '../../utils/lyrics/textDirection';
import { getIntroCountdownSeconds, useVisualizerRuntime } from './runtime';
import './classic/SplitStageFocusLyrics.css';

// src/components/visualizer/SplitStageIntroPreviewOverlay.tsx
// Shared intro preview fallback for non-classic visualizers in Android landscape split-stage.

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

export interface SplitStageIntroPreviewOverlayProps {
    currentTime: MotionValue<number>;
    currentLineIndex: number;
    lines: Line[];
    theme: Theme;
    isDaylight?: boolean;
    showText?: boolean;
    lyricsFontScale?: number;
    onLyricLineSeek?: (lyricTimeSec: number) => void;
    onActiveChange?: (active: boolean) => void;
}

const formatCountdownSeconds = (seconds: number | null): number | null => {
    if (seconds === null || !Number.isFinite(seconds) || seconds <= 0.25) {
        return null;
    }
    return Math.ceil(seconds);
};

export const SplitStageIntroPreviewOverlay: React.FC<SplitStageIntroPreviewOverlayProps> = ({
    currentTime,
    currentLineIndex,
    lines,
    theme,
    isDaylight = false,
    showText = true,
    lyricsFontScale = 1,
    onLyricLineSeek,
    onActiveChange,
}) => {
    const {
        activeLine,
        introPreviewLines,
        introCountdownSeconds,
    } = useVisualizerRuntime({
        currentTime,
        currentLineIndex,
        lines,
        getLineEndTime: getLineRenderEndTime,
    });

    const isActive = showText && !activeLine && introPreviewLines.length > 0;
    const [countdownSec, setCountdownSec] = useState<number | null>(() => (
        isActive ? formatCountdownSeconds(introCountdownSeconds) : null
    ));

    useEffect(() => {
        onActiveChange?.(isActive);
        return () => {
            onActiveChange?.(false);
        };
    }, [isActive, onActiveChange]);

    useEffect(() => {
        if (!isActive) {
            setCountdownSec(null);
            return;
        }
        const next = formatCountdownSeconds(getIntroCountdownSeconds(introPreviewLines, currentTime.get()));
        setCountdownSec(prev => (prev === next ? prev : next));
    }, [currentTime, introPreviewLines, isActive]);

    useMotionValueEvent(currentTime, 'change', (latest: number) => {
        if (!isActive) {
            return;
        }
        const next = formatCountdownSeconds(getIntroCountdownSeconds(introPreviewLines, latest));
        setCountdownSec(prev => (prev === next ? prev : next));
    });

    const fontFamily = resolveThemeFontStack(theme);
    const leadWeight = resolveThemeFontWeight(theme, 700);
    const secondaryWeight = resolveThemeFontWeight(theme, 500);
    const scale = Number.isFinite(lyricsFontScale) && lyricsFontScale > 0 ? lyricsFontScale : 1;
    const leadFontSize = `clamp(${(1.45 * scale).toFixed(3)}rem, ${(2.4 * scale).toFixed(3)}vw, ${(2.15 * scale).toFixed(3)}rem)`;
    const secondaryFontSize = `clamp(${(1.05 * scale).toFixed(3)}rem, ${(1.65 * scale).toFixed(3)}vw, ${(1.4 * scale).toFixed(3)}rem)`;

    const primaryColor = isDaylight ? (theme.primaryColor || '#18181b') : (theme.primaryColor || '#ffffff');
    const secondaryColor = isDaylight ? (theme.secondaryColor || '#3f3f46') : (theme.secondaryColor || '#e4e4e7');
    const accentColor = theme.accentColor || primaryColor;
    const leadShadow = isDaylight
        ? `0 2px 14px ${colorWithAlpha(theme.backgroundColor || '#ffffff', 0.32)}`
        : `0 4px 20px rgba(8, 10, 22, 0.42)`;

    if (!isActive) {
        return null;
    }

    return (
        <motion.div
            key="split-stage-shared-intro-preview"
            data-testid="split-stage-shared-intro-preview"
            data-visualizer-safe-area="true"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
            className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center px-8 py-10"
            style={{ fontFamily }}
        >
            <div className="flex w-full max-w-2xl flex-col items-start gap-4 text-left">
                <div className="flex items-center gap-3">
                    <IntroBreathingDots color={accentColor} />
                    {countdownSec !== null ? (
                        <span
                            data-testid="split-stage-intro-countdown-seconds"
                            className="text-xs tracking-[0.14em] tabular-nums"
                            style={{
                                color: colorWithAlpha(secondaryColor, 0.8),
                                fontWeight: secondaryWeight,
                            }}
                        >
                            {countdownSec}s
                        </span>
                    ) : null}
                </div>

                <div className="flex w-full flex-col items-start gap-2.5">
                    {introPreviewLines.slice(0, 3).map((line, index) => {
                        const isLead = index === 0;
                        const opacity = isLead ? 0.94 : index === 1 ? 0.72 : 0.54;
                        const dir = resolveLyricTextDirection(line.fullText);
                        const content = (
                            <span
                                dir={dir}
                                className="block leading-snug"
                                style={{
                                    fontSize: isLead ? leadFontSize : secondaryFontSize,
                                    fontWeight: isLead ? leadWeight : secondaryWeight,
                                    color: isLead ? primaryColor : secondaryColor,
                                    opacity,
                                    textShadow: isLead ? leadShadow : undefined,
                                }}
                            >
                                {line.fullText}
                            </span>
                        );

                        if (onLyricLineSeek) {
                            return (
                                <button
                                    key={`${line.startTime}-${index}`}
                                    type="button"
                                    onClick={() => onLyricLineSeek(line.startTime)}
                                    className="pointer-events-auto max-w-full cursor-pointer rounded-lg px-1.5 py-0.5 text-left transition-opacity hover:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                                >
                                    {content}
                                </button>
                            );
                        }

                        return (
                            <div key={`${line.startTime}-${index}`} className="max-w-full px-1.5 py-0.5">
                                {content}
                            </div>
                        );
                    })}
                </div>
            </div>
        </motion.div>
    );
};

export default SplitStageIntroPreviewOverlay;
