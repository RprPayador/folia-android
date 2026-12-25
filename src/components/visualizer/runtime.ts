import { MotionValue } from 'framer-motion';
import { useMemo } from 'react';
import { Line } from '../../types';

// Shared runtime helpers for all visualizers.
// This file is intentionally tiny: it only answers "what line should I care about right now?"
// and "should I preheat the next line yet?" so each renderer can stay opinionated about its own layout.
export interface VisualizerPreheatWindow {
    minLead: number;
    maxLead: number;
}

interface GetRecentCompletedLineOptions {
    lines: Line[];
    currentLineIndex: number;
    currentTime: number;
    getLineEndTime?: (line: Line) => number;
}

interface PrepareActiveAndUpcomingOptions<TPreparedState> {
    activeLine: Line | null | undefined;
    upcomingLine: Line | null | undefined;
    prepareLine: (line: Line | null | undefined) => TPreparedState | null;
}

interface UseVisualizerRuntimeOptions {
    currentTime: MotionValue<number>;
    currentLineIndex: number;
    lines: Line[];
    getLineEndTime?: (line: Line) => number;
}

interface VisualizerRuntimeState {
    currentTimeValue: number;
    activeLine: Line | null;
    recentCompletedLine: Line | null;
    upcomingLine: Line | null;
    nextLines: Line[];
    introPreviewLines: Line[];
    introCountdownSeconds: number | null;
}

/** Returns true when a lyric string contains at least one readable letter or digit (including CJK). */
export const hasReadableLyricText = (text?: string | null): boolean => Boolean(text && /[\p{L}\p{N}]/u.test(text));

// This only matters when there is no active line.
// It is mainly here so subtitle overlays can keep showing the last translation during small gaps.
export const getRecentCompletedLine = ({
    lines,
    currentLineIndex,
    currentTime,
    getLineEndTime = (line: Line) => line.endTime,
}: GetRecentCompletedLineOptions): Line | null => {
    if (currentLineIndex !== -1 || lines.length === 0) {
        return null;
    }

    for (let i = lines.length - 1; i >= 0; i--) {
        if (currentTime > getLineEndTime(lines[i])) {
            return lines[i];
        }
    }

    return null;
};

// If a line is active, upcoming is just the next line in the array.
// If nothing is active yet, upcoming means "the first line whose startTime is still ahead of us".
export const getUpcomingLine = (
    lines: Line[],
    currentLineIndex: number,
    currentTime: number
): Line | null => {
    const activeLine = lines[currentLineIndex];
    if (activeLine) {
        return lines[currentLineIndex + 1] ?? null;
    }

    for (const line of lines) {
        if (line.startTime > currentTime) {
            return line;
        }
    }

    return null;
};

// Most modes only need 1-2 lines of lookahead for subtitles or preheat, so keep this cheap and explicit.
export const getUpcomingLines = (
    lines: Line[],
    currentLineIndex: number,
    count = 2
): Line[] => {
    if (currentLineIndex < 0) {
        return [];
    }

    return lines.slice(currentLineIndex + 1, currentLineIndex + 1 + count);
};

// Before the first vocal line (intro or long interlude when currentLineIndex < 0), collect up to
// `count` readable upcoming lines so the stage can present an opening lyric preview instead of empty space.
export const getIntroPreviewLines = (
    lines: Line[],
    currentTime: number,
    count = 3,
): Line[] => {
    if (lines.length === 0 || count <= 0) {
        return [];
    }

    const preview: Line[] = [];
    for (const line of lines) {
        if (line.startTime > currentTime && hasReadableLyricText(line.fullText)) {
            preview.push(line);
            if (preview.length >= count) {
                break;
            }
        }
    }
    return preview;
};

/** Seconds remaining until the first intro preview line begins, or null when none are queued. */
export const getIntroCountdownSeconds = (
    introPreviewLines: readonly Line[],
    currentTime: number,
): number | null => {
    const first = introPreviewLines[0];
    if (!first) {
        return null;
    }
    return Math.max(0, first.startTime - currentTime);
};

// The lines after the one the bottom subtitle shows: the active line, or in a gap the line just sung
// (the subtitle keeps that one up), so a "next" row does not drop out between two lines.
export const getSubtitleNextLines = (
    lines: Line[],
    currentLineIndex: number,
    recentCompletedLine: Line | null,
    count = 2
): Line[] => getUpcomingLines(
    lines,
    currentLineIndex >= 0 || !recentCompletedLine ? currentLineIndex : lines.indexOf(recentCompletedLine),
    count
);

// Preheat windows are deliberately defined in lead time, not absolute timestamps.
// That makes them easier to tune per visualizer without coupling to line duration.
export const shouldPreheatLine = (
    line: Line | null | undefined,
    currentTime: number,
    window: VisualizerPreheatWindow
): boolean => {
    if (!line) {
        return false;
    }

    const leadTime = line.startTime - currentTime;
    return leadTime >= window.minLead && leadTime <= window.maxLead;
};

// Common prepare flow:
// 1. prepare the active line if there is one,
// 2. always try to warm the upcoming line as a side effect,
// 3. return only the active prepared state to the caller.
export const prepareActiveAndUpcoming = <TPreparedState>({
    activeLine,
    upcomingLine,
    prepareLine,
}: PrepareActiveAndUpcomingOptions<TPreparedState>): TPreparedState | null => {
    if (!activeLine) {
        prepareLine(upcomingLine);
        return null;
    }

    const currentState = prepareLine(activeLine);
    prepareLine(upcomingLine);
    return currentState;
};

// This hook is intentionally just a small runtime bundle.
// Heavy layout/canvas work should not live here, otherwise every mode would pay for the same abstraction.
export const useVisualizerRuntime = ({
    currentTime,
    currentLineIndex,
    lines,
    getLineEndTime,
}: UseVisualizerRuntimeOptions): VisualizerRuntimeState => {
    const currentTimeValue = currentTime.get();
    const activeLine: Line | null = lines[currentLineIndex] ?? null;

    const recentCompletedLine = useMemo(() => getRecentCompletedLine({
        lines,
        currentLineIndex,
        currentTime: currentTimeValue,
        getLineEndTime,
    }), [currentLineIndex, currentTimeValue, getLineEndTime, lines]);

    const upcomingLine = useMemo(
        () => getUpcomingLine(lines, currentLineIndex, currentTimeValue),
        [currentLineIndex, currentTimeValue, lines]
    );

    const nextLines = useMemo(
        () => getSubtitleNextLines(lines, currentLineIndex, recentCompletedLine),
        [currentLineIndex, lines, recentCompletedLine]
    );

    const introPreviewLines = useMemo(
        () => (currentLineIndex < 0 && !activeLine ? getIntroPreviewLines(lines, currentTimeValue, 3) : []),
        [activeLine, currentLineIndex, currentTimeValue, lines]
    );

    const introCountdownSeconds = useMemo(
        () => getIntroCountdownSeconds(introPreviewLines, currentTimeValue),
        [currentTimeValue, introPreviewLines]
    );

    return {
        currentTimeValue,
        activeLine,
        recentCompletedLine,
        upcomingLine,
        nextLines,
        introPreviewLines,
        introCountdownSeconds,
    };
};
