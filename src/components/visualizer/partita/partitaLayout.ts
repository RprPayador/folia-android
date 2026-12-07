import React from 'react';
import { DEFAULT_PARTITA_TUNING, Line, Theme, Word as WordType, type PartitaTuning } from '../../../types';
import { buildDisplayWordsFromLayoutUnits, buildPostLyricLayoutUnits, type LyricLayoutUnit } from '../../../utils/lyrics/cjkSemanticLayout';
import { getWordSegmentationKey } from '../../../utils/lyrics/wordSegmentation';
import { type VisualizerPreheatWindow } from '../runtime';
import { resolveWordColor } from '../wordColoring';
import { rememberBounded } from '../../../utils/textMeasureCache';

// src/components/visualizer/partita/partitaLayout.ts
// 云阶的分栏布局：把当前行切成 chunk 排进若干列，算出每个词的偏移 / 旋转 / 缩放，并按 key 缓存。

export interface WordLayoutConfig {
    id: string;
    x: number;
    y: number;
    rotate: number;
    scale: number;
    marginBottom: string;
    alignSelf: string;
    passedRotate: number;
}

interface LineLayoutConfig {
    perspective: number;
    justifyContent: string;
    alignItems: string;
    columnGap: string;
}

interface PartitaColumn {
    id: string;
    words: Array<{
        chunkUnits: LyricLayoutUnit[];
        chunkWords: WordType[];
        displayWords: WordType[];
        config: WordLayoutConfig;
        order: number;
        rowIndex: number;
    }>;
}

export interface PartitaSequentialLayout {
    columns: PartitaColumn[];
    totalGraphemes: number;
    lineConfig: LineLayoutConfig;
}

export const EMPTY_PARTITA_LAYOUT: PartitaSequentialLayout = {
    columns: [],
    totalGraphemes: 0,
    lineConfig: {
        perspective: 1000,
        justifyContent: 'justify-center',
        alignItems: 'items-center',
        columnGap: '1.6rem',
    },
};

const PARTITA_LAYOUT_CACHE_LIMIT = 48;
// Inline-end so the gap trails each word in an RTL chunk too.
export const PARTITA_WORD_LAYOUT_STYLE: React.CSSProperties = { marginInlineEnd: '0.8rem' };
export const PARTITA_PREHEAT_WINDOW: VisualizerPreheatWindow = {
    minLead: 0.18,
    maxLead: 1.2,
};

const isCJK = (text: string) => /[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]/.test(text);
const graphemeSegmenter = typeof Intl !== 'undefined'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;
const splitGraphemes = (text: string) => {
    if (!text) return [] as string[];
    if (graphemeSegmenter) {
        return Array.from(graphemeSegmenter.segment(text), ({ segment }) => segment);
    }
    return Array.from(text);
};
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const clampPartitaStagger = (value: number, fallback: number) => Number.isFinite(value)
    ? clamp(value, 0, 180)
    : fallback;

export const resolvePartitaTuning = (tuning?: PartitaTuning): PartitaTuning => {
    const rawMin = clampPartitaStagger(tuning?.staggerMin ?? DEFAULT_PARTITA_TUNING.staggerMin, DEFAULT_PARTITA_TUNING.staggerMin);
    const rawMax = clampPartitaStagger(tuning?.staggerMax ?? DEFAULT_PARTITA_TUNING.staggerMax, DEFAULT_PARTITA_TUNING.staggerMax);

    return {
        showGuideLines: tuning?.showGuideLines ?? DEFAULT_PARTITA_TUNING.showGuideLines,
        useSemanticLayout: tuning?.useSemanticLayout ?? DEFAULT_PARTITA_TUNING.useSemanticLayout,
        staggerMin: Math.min(rawMin, rawMax),
        staggerMax: Math.max(rawMin, rawMax),
        avoidOverlap: tuning?.avoidOverlap ?? DEFAULT_PARTITA_TUNING.avoidOverlap,
    };
};

/** Each display word's own small random offset, turn and drift inside its chunk (the chunk's position is on its container). */
export const buildPartitaWordConfigs = (
    displayWords: WordType[],
    rowConfig: WordLayoutConfig,
    intensity: Theme['animationIntensity'],
): WordLayoutConfig[] => {
    const isCalm = intensity === 'calm';
    const isChaotic = intensity === 'chaotic';
    const baseSpread = isChaotic ? 15 : isCalm ? 0 : 6;
    const baseRotate = isChaotic ? 8 : isCalm ? 0 : 3;

    return displayWords.map((_, idx) => {
        const wordSeed = displayWords[0].startTime + idx * 7.13;
        const random = (offset: number) => {
            const x = Math.sin(wordSeed + offset) * 10000;
            return x - Math.floor(x);
        };

        return {
            id: `${rowConfig.id}-w${idx}`,
            x: (random(1) - 0.5) * baseSpread * 2,
            y: (random(2) - 0.5) * baseSpread * 2,
            rotate: (random(3) - 0.5) * baseRotate * 2,
            scale: rowConfig.scale,
            marginBottom: '0',
            alignSelf: 'auto',
            passedRotate: (random(8) - 0.5) * 20,
        };
    });
};

export const getActiveColor = (wordText: string, theme: Theme) => {
    return resolveWordColor(wordText, theme.wordColors, theme.accentColor);
};

/** A chunk's layout width in px: its glyphs at the main size, the 0.8rem word gaps, and its padding. */
const estimateChunkWidthPx = (units: LyricLayoutUnit[], fontPx: number): number => {
    const text = units.flatMap(unit => unit.words).map(word => word.text.trim()).join('');
    const graphemes = splitGraphemes(text.replace(/\s+/g, '')).length;
    // PARTITA_WORD_LAYOUT_STYLE's 0.8rem after every word, and the chunk's 0.5rem padding a side.
    return graphemes * fontPx + units.length * 0.8 * 16 + 0.5 * 16 * 2;
};

/** The chunks of a line, split as evenly as the count allows (the first columns take the extra chunk). */
const getColumnRowCounts = (chunkCount: number, columnCount: number): number[] => (
    Array.from({ length: columnCount }, (_, columnIndex) => (
        Math.floor(chunkCount / columnCount) + (columnIndex < chunkCount % columnCount ? 1 : 0)
    ))
);

const buildSequentialColumns = (line: Line, theme: Theme, windowWidth: number, windowHeight: number, tuning: PartitaTuning): PartitaSequentialLayout => {
    // Partita wants the line to feel "composed", not scattered.
    // So instead of throwing each word around independently, first decide how many chunks/rows the line should have.
    const intensity = theme.animationIntensity;
    const isChaotic = intensity === 'chaotic';
    const isCalm = intensity === 'calm';
    const totalGraphemes = Math.max(splitGraphemes(line.fullText.replace(/\s+/g, '')).length, line.words.length, 1);
    const layoutUnits = buildPostLyricLayoutUnits(line, {
        semantic: tuning.useSemanticLayout,
        sticky: true,
    });

    const columns: PartitaColumn[] = [];

    const baseRowHeight = 100;
    const availableHeight = windowHeight * 0.65;
    const maxRows = Math.max(1, Math.floor(availableHeight / baseRowHeight));
    const availableWidth = Math.max(1, windowWidth - 64);
    // The main font size the style clamps to (VisualizerPartita.tsx); only used to judge how many
    // columns fit before the fit has to shrink the line. A long line is drawn at 0.8 of it.
    const fontPx = Math.min(Math.max(2.5 * 16, windowWidth * 0.07), 9 * 16)
        * (totalGraphemes > 40 ? 0.8 : 1);
    // A column needs a chunk plus the room its edge words reach on both sides; three em is the least
    // that reads as a column rather than a smear. A phone keeps the old single stack: two columns of
    // three-character words would be almost as wide as the screen and shrink the whole line.
    const maxColumns = windowWidth < 600
        ? 1
        : Math.max(1, Math.floor(availableWidth / (fontPx * 3)));
    // Chunks of about three graphemes keep the staircase readable; rows are capped by the height and
    // the width the columns may take.
    const chunkCount = Math.min(
        layoutUnits.length,
        Math.max(1, Math.ceil(totalGraphemes / 3)),
        maxRows * maxColumns,
    );
    // A column needs at least one chunk; an empty column would only add its margins.
    const usableColumns = Math.min(maxColumns, Math.max(1, chunkCount));

    let seed = line.startTime;
    const random = () => {
        const x = Math.sin(seed++) * 10000;
        return x - Math.floor(x);
    };

    const chunks: LyricLayoutUnit[][] = [];
    let remainingUnits = layoutUnits.length;
    let remainingChunks = chunkCount;
    let unitIndex = 0;

    for (let c = 0; c < chunkCount; c++) {
        // Chunk lengths are intentionally uneven.
        // Perfectly even splitting looked too mechanical and killed the handwritten score vibe.
        const isLastChunk = c === chunkCount - 1;
        const avg = remainingUnits / remainingChunks;

        let chunkLength = 1;
        if (isLastChunk) {
            chunkLength = remainingUnits;
        } else {
            const max = Math.ceil(avg * 1.5);
            const min = 1;
            const randVal = random();
            chunkLength = Math.max(min, Math.min(max, Math.round(avg + (randVal - 0.5) * avg)));
        }

        chunkLength = Math.max(1, Math.min(chunkLength, remainingUnits - (remainingChunks - 1)));

        chunks.push(layoutUnits.slice(unitIndex, unitIndex + chunkLength));
        unitIndex += chunkLength;
        remainingUnits -= chunkLength;
        remainingChunks--;
    }

    // Fill the columns in reading order: the first chunks sit in the first column, the rest below it,
    // then the next column. Keep the per-column counts as even as the chunk count allows.
    // Fewer columns means fewer em margins and a bigger font, so only add a column while the fit
    // stays above 0.7; among those, take the most columns so the line reaches across the screen
    // (issue #4: the line sat in the middle). Below 0.7 the type gives up more than the width is worth.
    const chunkWidthsPx = chunks.map(units => estimateChunkWidthPx(units, fontPx));
    const estimatedWidth = (candidate: number): number => {
        let widthPx = 0;
        let cursor = 0;
        getColumnRowCounts(chunkCount, candidate).forEach(rows => {
            let widestPx = 0;
            for (let row = 0; row < rows; row++) {
                widestPx = Math.max(widestPx, chunkWidthsPx[cursor + row] ?? 0);
            }
            cursor += rows;
            // The column's inline margins: what the edge words reach past their boxes, at least this.
            widthPx += widestPx + 2 * fontPx;
        });
        return widthPx;
    };
    const fits = Array.from({ length: usableColumns }, (_, index) => availableWidth / Math.max(1, estimatedWidth(index + 1)));
    let filling = -1;
    fits.forEach((fit, index) => {
        if (fit <= 1.15 && fit >= 0.7) filling = index;
    });
    // A short window caps the rows, so the columns must take the rest of the chunks; otherwise the
    // line would grow taller than the space that produced the chunk cap in the first place.
    const requiredColumns = Math.ceil(chunkCount / maxRows);
    // No column count fills the width: a narrow line spreads over every column it may take, a line too
    // wide for any of them stays on one column and lets the fit shrink it.
    const fittedColumns = filling >= 0 ? filling + 1 : fits.every(fit => fit > 1.15) ? usableColumns : 1;
    const columnCount = Math.max(fittedColumns, requiredColumns);
    const columnRowCounts = getColumnRowCounts(chunkCount, columnCount);
    // The width-aware layout keeps the horizontal stagger small so two neighbouring columns do not
    // push their rows into each other; the vertical stagger and the scale variation stay.
    const horizontalStaggerFactor = columnCount > 1 ? 0.35 : 1;

    let chunkIndex = 0;
    columnRowCounts.forEach((rowCount, columnIndex) => {
        const columnWords: PartitaColumn['words'] = [];

        for (let rowIndex = 0; rowIndex < rowCount; rowIndex++) {
            const chunkUnits = chunks[chunkIndex];
            chunkIndex += 1;

            const chunkWords = chunkUnits.flatMap(unit => unit.words);
            const displayWords = buildDisplayWordsFromLayoutUnits(chunkUnits);
            if (chunkWords.length === 0) continue;

            const mergedTextForConfig = chunkWords.map(w => w.text.trim()).join('');
            const graphemeCount = splitGraphemes(mergedTextForConfig.replace(/\s+/g, '')).length;
            const rowBias = rowIndex - (rowCount - 1) / 2;

            const isStaggeredLeft = rowIndex % 2 === 0;

            // Stagger is the core "Partita" move.
            // The chunk positions should feel offset and sequenced, but still readable as a single line.
            const staggerMagnitude = tuning.staggerMin + random() * Math.max(tuning.staggerMax - tuning.staggerMin, 0);
            const staggerX = (isStaggeredLeft ? -1 : 1) * staggerMagnitude * horizontalStaggerFactor;

            const staggerScale = isCalm ? 1 : columnCount > 1
                ? 0.9 + random() * 0.3
                : 0.8 + random() * 0.9;

            columnWords.push({
                chunkUnits,
                chunkWords,
                displayWords,
                order: chunkIndex - 1,
                rowIndex,
                config: {
                    id: `${columnIndex}-${rowIndex}-${chunkWords[0].startTime}`,
                    x: staggerX,
                    y: isCalm ? 0 : rowBias * 2.5,
                    rotate: isChaotic ? (isStaggeredLeft ? -3 : 3) : 0,
                    scale: (isChaotic ? 1 + Math.min(graphemeCount * 0.01, 0.05) : 1) * staggerScale,
                    marginBottom: isChaotic ? '0.4rem' : '0.6rem',
                    alignSelf: 'center',
                    passedRotate: (rowIndex % 2 === 0 ? 1 : -1) * (isChaotic ? 6 : 3),
                },
            });
        }

        if (columnWords.length > 0) {
            columns.push({
                id: `column-${line.startTime}-${columnIndex}`,
                words: columnWords,
            });
        }
    });

    return {
        columns,
        totalGraphemes,
        lineConfig: {
            perspective: theme.animationIntensity === 'chaotic' ? 720 : 1000,
            alignItems: 'items-center',
            justifyContent: 'justify-center',
            // With avoidOverlap the column margins already part the columns, in em of the lyric size, so
            // the whole line (gaps included) shrinks together in the fit. Without it the fixed gap stays.
            columnGap: tuning.avoidOverlap ? '0' : '2rem',
        },
    };
};

export const buildPartitaLayoutCacheKey = (
    line: Line,
    theme: Theme,
    windowWidth: number,
    windowHeight: number,
    tuning: PartitaTuning
) => {
    const windowWidthBucket = Math.round(windowWidth / 24);
    const windowHeightBucket = Math.round(windowHeight / 24);
    return [
        'semantic-layout-v1',
        line.startTime,
        line.endTime,
        line.words.length,
        line.fullText,
        // The saved split feeds buildPostLyricLayoutUnits below, so it changes the columns. The
        // cache outlives a re-segmentation of the song playing (it is only bounded by its LRU),
        // so without this a line already on screen kept the layout built from the old split.
        getWordSegmentationKey(line),
        theme.animationIntensity,
        theme.fontWeight ?? 'auto',
        windowWidthBucket,
        windowHeightBucket,
        tuning.staggerMin,
        tuning.staggerMax,
        tuning.showGuideLines ? 1 : 0,
        tuning.useSemanticLayout ? 1 : 0,
    ].join('|');
};

export const getOrBuildPartitaLayout = (
    cache: Map<string, PartitaSequentialLayout>,
    line: Line,
    theme: Theme,
    windowWidth: number,
    windowHeight: number,
    tuning: PartitaTuning
): PartitaSequentialLayout => {
    const cacheKey = buildPartitaLayoutCacheKey(line, theme, windowWidth, windowHeight, tuning);
    const cached = cache.get(cacheKey);
    if (cached) {
        // Layout cache matters here because rebuilding columns on every frame would be pointless and expensive.
        return cached;
    }

    const layout = buildSequentialColumns(line, theme, windowWidth, windowHeight, tuning);
    return rememberBounded(cache, cacheKey, layout, PARTITA_LAYOUT_CACHE_LIMIT);
};
