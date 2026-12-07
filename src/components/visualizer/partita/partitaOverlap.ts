import type React from 'react';
import { getGlowWordOverflow, getGlowWordPairGap, getGlowWordReach, GLOW_WORD_LINE_HEIGHT } from '../glowWordOverlap';
import type { WordLayoutConfig } from './partitaLayout';

// src/components/visualizer/partita/partitaOverlap.ts
// 云阶的「防止文字重叠」：相邻两个词、相邻两行成对地算，按它们实际朝对方伸出多少留出刚好不碰的距离，
// 放得下时仍是原来的 0.8rem 词距和行距。词宽按 em 给（字号由 clamp 决定，这里拿不到 px），
// 词的随机偏移是 px，两种单位分开算，再用 CSS 的 max() / calc() 拼起来。

/** The word gap Partita always had (PARTITA_WORD_LAYOUT_STYLE): the least two words ever sit apart. */
const WORD_GAP = '0.8rem';

/** A hair of room past touching, in em. */
const BREATH_EM = 0.05;

/**
 * The 0.8rem word gap in em at its largest, for the row's turn estimate: the main size can come down
 * to about 1rem (2.5rem, times the long-line density 0.8, times the fit's floor 0.5).
 */
const WORD_GAP_EM_AT_MOST = 0.8;

/** PartitaChunk's vertical padding (0.2rem a side), which already parts two rows' word boxes. */
const CHUNK_PADDING_Y = '0.2rem';

/** A small px clearance for the row gap, so canvas-measured widths and DOM rounding cannot touch. */
const ROW_BREATH_PX = 2;

/** One chunk as the spacing needs it: its display words' widths in em, their configs, the chunk's own. */
export interface PartitaOverlapRow {
    widthsEm: number[];
    wordConfigs: WordLayoutConfig[];
    config: WordLayoutConfig;
    rtl: boolean;
}

/** What a chunk applies: each word's inline-end gap, and its own top (first row only) and bottom margins. */
export interface PartitaRowSpacing {
    words: React.CSSProperties[];
    marginTop?: string;
    marginBottom: string;
}

const lengthOf = (em: number, px: number) => `calc(${em.toFixed(3)}em + ${px.toFixed(1)}px)`;

/** How far a row's words reach above and below their boxes: the em part and the px part, each at its deepest. */
const rowReach = (row: PartitaOverlapRow) => {
    let topEm = Number.NEGATIVE_INFINITY;
    let bottomEm = Number.NEGATIVE_INFINITY;
    let topPx = Number.NEGATIVE_INFINITY;
    let bottomPx = Number.NEGATIVE_INFINITY;
    let rowWidthEm = 0;
    row.wordConfigs.forEach((wordConfig, index) => {
        const widthEm = row.widthsEm[index] ?? 0;
        const reach = getGlowWordReach(widthEm, 1, wordConfig);
        // Past the word box, or (negative) short of it: a word drawn smaller than its box gives room back.
        const overHeight = reach.halfHeight - GLOW_WORD_LINE_HEIGHT / 2;
        topEm = Math.max(topEm, overHeight);
        bottomEm = Math.max(bottomEm, overHeight);
        // The word's own jitter is in px: it moves the drawing the same way whatever the font size.
        topPx = Math.max(topPx, -wordConfig.y);
        bottomPx = Math.max(bottomPx, wordConfig.y);
        rowWidthEm += Math.max(widthEm, 2 * reach.halfWidth) + WORD_GAP_EM_AT_MOST;
    });
    // A turned row lifts one end and drops the other by up to half its width times the sine.
    const turnEm = (rowWidthEm / 2) * Math.abs(Math.sin((row.config.rotate * Math.PI) / 180));
    return { topEm: topEm + turnEm, bottomEm: bottomEm + turnEm, topPx, bottomPx };
};

/** What a column keeps on its inline sides so its edge words can grow past their boxes. */
export interface PartitaColumnSpacing {
    marginInlineStart: string;
    marginInlineEnd: string;
}

/** PartitaChunk's horizontal padding (0.5rem a side), which already parts a word from the column edge. */
const CHUNK_PADDING_X = 8;

/** The guide line reaches 16px past the chunk; two columns' guides need not meet. */
const GUIDE_OVERHANG = 16;

/** A hair of room past touching, in px. */
const COLUMN_BREATH_PX = 2;

/**
 * The room a column needs on each side from its edge words' active / passed drawings, their own and
 * the chunk's px offsets, and the guide lines. Em for the part that grows with the type, px for the
 * offsets that do not, so the fit can shrink the whole thing without losing the px clearance.
 */
export const getPartitaColumnSpacing = (rows: PartitaOverlapRow[]): PartitaColumnSpacing => {
    let startEm = 0;
    let endEm = 0;
    let startPx = 0;
    let endPx = 0;

    rows.forEach(row => {
        const lastIndex = row.wordConfigs.length - 1;
        // The last word sits on the left for an RTL row, so the edge that faces each side changes.
        const leftIndex = row.rtl ? lastIndex : 0;
        const rightIndex = row.rtl ? 0 : lastIndex;
        const left = row.wordConfigs[leftIndex];
        const right = row.wordConfigs[rightIndex];

        const leftOverflow = getGlowWordOverflow(row.widthsEm[leftIndex] ?? 0, 1, left);
        const rightOverflow = getGlowWordOverflow(row.widthsEm[rightIndex] ?? 0, 1, right);
        startEm = Math.max(startEm, leftOverflow.left);
        endEm = Math.max(endEm, rightOverflow.right);
        // The word's and the chunk's own offsets are px. A positive x moves the drawing right, so it
        // eats into the left clearance and adds to the right one.
        startPx = Math.max(startPx, -left.x - row.config.x - CHUNK_PADDING_X + GUIDE_OVERHANG + COLUMN_BREATH_PX);
        endPx = Math.max(endPx, right.x + row.config.x - CHUNK_PADDING_X + GUIDE_OVERHANG + COLUMN_BREATH_PX);
    });

    return {
        marginInlineStart: lengthOf(Math.max(0, startEm), Math.max(0, startPx)),
        marginInlineEnd: lengthOf(Math.max(0, endEm), Math.max(0, endPx)),
    };
};

export const getPartitaOverlapSpacing = (rows: PartitaOverlapRow[]): PartitaRowSpacing[] => {
    const reaches = rows.map(rowReach);

    return rows.map((row, rowIndex) => {
        const direction = row.rtl ? 'rtl' : 'ltr';
        const words = row.wordConfigs.map((wordConfig, index): React.CSSProperties => {
            const next = row.wordConfigs[index + 1];
            if (!next) return { marginInlineEnd: WORD_GAP };
            // Reaches in em (no offsets), the offsets' share in px.
            const gapEm = getGlowWordPairGap(
                { width: row.widthsEm[index] ?? 0, pose: wordConfig },
                { width: row.widthsEm[index + 1] ?? 0, pose: next },
                1,
            );
            const gapPx = row.rtl ? next.x - wordConfig.x : wordConfig.x - next.x;
            return { marginInlineEnd: `max(${WORD_GAP}, ${lengthOf(gapEm + BREATH_EM, gapPx)})` };
        });

        const reach = reaches[rowIndex];
        const below = reaches[rowIndex + 1];
        // Room the two rows' word boxes need between them, less the chunk padding already there.
        const marginBottom = below
            ? `max(${row.config.marginBottom}, calc(${lengthOf(reach.bottomEm + below.topEm + BREATH_EM, reach.bottomPx + below.topPx + ROW_BREATH_PX)} - 2 * ${CHUNK_PADDING_Y}))`
            : `max(${row.config.marginBottom}, calc(${lengthOf(reach.bottomEm, reach.bottomPx + ROW_BREATH_PX)} - ${CHUNK_PADDING_Y}))`;

        return {
            words,
            marginTop: rowIndex === 0 ? `max(0px, calc(${lengthOf(reach.topEm, reach.topPx + ROW_BREATH_PX)} - ${CHUNK_PADDING_Y}))` : undefined,
            marginBottom,
        };
    });
};
