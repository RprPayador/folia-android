import type { Line } from '../../../../types';
import { buildMonetDisplayTokens, splitMonetGraphemes, type MonetDisplayToken } from '../../../visualizer/monet/monetLyricsModel';
import { resolveThemeFontStack, resolveThemeTranslationFontStack, resolveThemeFontWeight } from '../../../../utils/fontStacks';
import type { LatticeLyricInput } from './types';
import { resolveMonetFillWidth } from '../../../visualizer/monet/monetLyricMotion';
import { resolveLyricTextDirection } from '../../../../utils/lyrics/textDirection';

// src/components/app/lattice/lyrics/latticeLyricLayout.ts
export type MeasureText = (text: string, font: string) => { width: number; height: number };
export const showsLatticeTranslation = (input: LatticeLyricInput) =>
    input.showSubtitleTranslation !== false && !input.hideTranslationSubtitle && input.subtitleContentMode !== 'none';

/** Fits a fixed lyric budget, never the current sentence, so line changes cannot pump the font size. */
export function resolveLatticeTypography(input: LatticeLyricInput, width: number, height: number, measure: MeasureText) {
    const family = resolveThemeFontStack(input.theme);
    const translationFamily = resolveThemeTranslationFontStack(input.subtitleTheme ?? input.theme);
    const weight = resolveThemeFontWeight(input.theme, 600);
    const translationWeight = resolveThemeFontWeight(input.subtitleTheme ?? input.theme, 500);
    const showTranslation = showsLatticeTranslation(input);
    const fits = (size: number) => {
        const main = measure('国Agyp', `${weight} ${size}px ${family}`);
        const sub = measure('国Agyp', `${translationWeight} ${size * 0.5}px ${translationFamily}`);
        const lineHeight = Math.max(size * 1.18, main.height + 2);
        const budget = lineHeight * (3 + 2 * 0.72) + size * 0.49 * 2 + size * 1.2
            + (showTranslation ? Math.max(size * 0.5 * 1.35, sub.height + 2) * 2 + size * 0.3 : 0);
        return budget <= height && main.width * 3 <= Math.max(0, width - size * 1.2);
    };
    // The largest of 24–64 that fits, by bisection: a bigger size only ever needs more room, and every probe
    // is two canvas measurements of a font the cache has not seen, which a 41-step walk paid up to 82 times
    // (on every mount, and again on every resize). Nothing fits: 24.
    let fontPx = 24;
    for (let low = 24, high = 64; low <= high;) {
        const size = (low + high) >> 1;
        if (fits(size)) { fontPx = size; low = size + 1; } else high = size - 1;
    }
    const font = `${weight} ${fontPx}px ${family}`;
    const translationPx = fontPx * 0.5;
    const translationFont = `${translationWeight} ${translationPx}px ${translationFamily}`;
    return { fontPx, font, translationPx, translationFont, showTranslation,
        lineHeight: Math.max(fontPx * 1.18, measure('国Agyp', font).height + 2),
        translationLineHeight: Math.max(translationPx * 1.35, measure('国Agyp', translationFont).height + 2),
        padding: Math.ceil(fontPx * 0.6) };
}
export type LatticeTypography = ReturnType<typeof resolveLatticeTypography>;
export interface LyricPiece {
    text: string; x: number; y: number; width: number; row: number;
    token: MonetDisplayToken; offsets: number[]; tokenOffset: number; translation: boolean;
    /** Right-to-left text: the piece is placed from the right edge and its sweep runs leftward. */
    rtl: boolean;
}

/** Finds the furthest end index in `[first + 1, limit]` whose measured width fits in `available`. */
const fitGraphemeSpan = (
    glyphs: string[],
    first: number,
    limit: number,
    available: number,
    font: string,
    measure: MeasureText,
): { last: number; text: string; width: number } => {
    const fullText = glyphs.slice(first, limit).join('');
    const fullWidth = measure(fullText, font).width;
    if (fullWidth <= available || limit <= first + 1) {
        return { last: limit, text: fullText, width: fullWidth };
    }
    let low = first + 1;
    let high = limit - 1;
    let best = first + 1;
    let bestText = glyphs[first];
    let bestWidth = measure(bestText, font).width;
    while (low <= high) {
        const mid = (low + high) >> 1;
        const candidate = glyphs.slice(first, mid).join('');
        const candidateWidth = measure(candidate, font).width;
        if (candidateWidth <= available) {
            best = mid;
            bestText = candidate;
            bestWidth = candidateWidth;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    return { last: best, text: bestText, width: bestWidth };
};

/**
 * Wraps at token boundaries; oversized tokens split only at grapheme boundaries, preserving their clock offsets.
 * RTL text fills each row from the right edge, so its first token sits rightmost.
 */
export function wrapLatticeTokens(tokens: MonetDisplayToken[], width: number, font: string,
    lineHeight: number, measure: MeasureText, translation = false, rtl = false): LyricPiece[] {
    const pieces: LyricPiece[] = [];
    let x = 0, row = 0;
    for (const token of tokens) {
        const hasNewline = token.text.includes('\n');
        // Untimed tokens (e.g. translation subtitles) never sweep grapheme-by-grapheme, so avoid
        // O(N) prefix measuring upfront and bisect only when a line actually wraps.
        if (!token.timed) {
            const fullWidth = hasNewline ? 0 : measure(token.text, font).width;
            if (!hasNewline && x > 0 && x + fullWidth > width) { row++; x = 0; }
            if (!hasNewline && x + fullWidth <= width) {
                if (token.text.length > 0) {
                    pieces.push({
                        text: token.text,
                        x: rtl ? width - x - fullWidth : x,
                        y: row * lineHeight,
                        width: fullWidth,
                        row,
                        token,
                        offsets: [0, fullWidth],
                        tokenOffset: 0,
                        translation,
                        rtl,
                    });
                    x += fullWidth;
                }
                continue;
            }
            const glyphs = splitMonetGraphemes(token.text);
            let first = 0;
            let consumedWidth = 0;
            while (first < glyphs.length) {
                if (glyphs[first] === '\n') { row++; x = 0; first++; continue; }
                let segmentEnd = first + 1;
                while (segmentEnd < glyphs.length && glyphs[segmentEnd] !== '\n') segmentEnd++;
                const fitted = fitGraphemeSpan(glyphs, first, segmentEnd, Math.max(0, width - x), font, measure);
                pieces.push({
                    text: fitted.text,
                    x: rtl ? width - x - fitted.width : x,
                    y: row * lineHeight,
                    width: fitted.width,
                    row,
                    token,
                    offsets: [0, fitted.width],
                    tokenOffset: consumedWidth,
                    translation,
                    rtl,
                });
                consumedWidth += fitted.width;
                x += fitted.width;
                first = fitted.last;
                if (first < glyphs.length && glyphs[first] !== '\n') { row++; x = 0; }
            }
            continue;
        }

        const glyphs = splitMonetGraphemes(token.text);
        const offsets = [0];
        for (let i = 1; i <= glyphs.length; i++) offsets.push(measure(glyphs.slice(0, i).join(''), font).width);
        const fullWidth = offsets.at(-1) ?? 0;
        if (!hasNewline && x > 0 && x + fullWidth > width) { row++; x = 0; }
        // Fast-path: the common case where an entire timed word fits on the current row.
        if (!hasNewline && x + fullWidth <= width) {
            if (glyphs.length > 0) {
                pieces.push({
                    text: token.text,
                    x: rtl ? width - x - fullWidth : x,
                    y: row * lineHeight,
                    width: fullWidth,
                    row,
                    token,
                    offsets,
                    tokenOffset: 0,
                    translation,
                    rtl,
                });
                x += fullWidth;
            }
            continue;
        }

        let first = 0;
        while (first < glyphs.length) {
            if (glyphs[first] === '\n') { row++; x = 0; first++; continue; }
            let segmentEnd = first + 1;
            while (segmentEnd < glyphs.length && glyphs[segmentEnd] !== '\n') segmentEnd++;
            const fitted = fitGraphemeSpan(glyphs, first, segmentEnd, Math.max(0, width - x), font, measure);
            pieces.push({
                text: fitted.text,
                x: rtl ? width - x - fitted.width : x,
                y: row * lineHeight,
                width: fitted.width,
                row,
                token,
                offsets,
                tokenOffset: offsets[first],
                translation,
                rtl,
            });
            x += fitted.width;
            first = fitted.last;
            if (first < glyphs.length && glyphs[first] !== '\n') { row++; x = 0; }
        }
    }
    return pieces;
}

export function layoutLatticeLine(line: Line, type: LatticeTypography, width: number, measure: MeasureText,
    romanization: boolean) {
    const tokens = buildMonetDisplayTokens(line);
    const rtl = resolveLyricTextDirection(line.fullText) === 'rtl';
    const pieces = wrapLatticeTokens(tokens, width, type.font, type.lineHeight, measure, false, rtl);
    const rows = (pieces.at(-1)?.row ?? 0) + 1;
    const translation = type.showTranslation ? (romanization ? line.romanization : line.translation) : '';
    const subToken: MonetDisplayToken = { text: translation ?? '', timed: false, startTime: null, endTime: null,
        key: 'translation', startOffset: 0, endOffset: translation?.length ?? 0, graphemeTimings: [] };
    const sub = translation ? wrapLatticeTokens([subToken], width, type.translationFont, type.translationLineHeight, measure, true,
        resolveLyricTextDirection(translation) === 'rtl')
        .filter(piece => piece.row < 2) : [];
    const textHeight = rows * type.lineHeight;
    for (const piece of sub) piece.y += textHeight + type.fontPx * 0.3;
    // A translation of the other direction keeps its own reading order but sits flush on the lyric's side.
    const rowStarts = new Map<number, number>(), rowEnds = new Map<number, number>();
    for (const piece of sub) {
        if (piece.rtl === rtl) continue;
        rowStarts.set(piece.row, Math.min(rowStarts.get(piece.row) ?? Infinity, piece.x));
        rowEnds.set(piece.row, Math.max(rowEnds.get(piece.row) ?? 0, piece.x + piece.width));
    }
    for (const piece of sub) {
        if (piece.rtl === rtl) continue;
        piece.x += rtl ? width - (rowEnds.get(piece.row) ?? width) : -(rowStarts.get(piece.row) ?? 0);
    }
    // `width`/`rtl` let the runtime scale an RTL line about its right edge, where its rows are flush.
    return { pieces: [...pieces, ...sub], rows, textHeight, width, rtl,
        height: textHeight + (sub.length ? type.fontPx * 0.3 + ((sub.at(-1)?.row ?? 0) + 1) * type.translationLineHeight : 0) };
}
export type LatticeLineLayout = ReturnType<typeof layoutLatticeLine>;

/** Follows the timed row in an oversized active block without changing font size or dropping text. */
export function resolveLatticeLongLineOffset(layout: LatticeLineLayout, time: number, available: number, lineHeight: number) {
    if (layout.height <= available) return 0;
    const timed = layout.pieces.filter(p => !p.translation && p.token.timed);
    let active = timed[0];
    for (const piece of timed) {
        const start = piece.token.startTime ?? Infinity, end = piece.token.endTime ?? Infinity;
        if (time < start) break;
        const front = resolveMonetFillWidth(time, start, end, piece.offsets, piece.token.graphemeTimings);
        if (front >= piece.tokenOffset) active = piece;
        if (time <= end && front < piece.tokenOffset + piece.width) break;
    }
    return Math.min(Math.max(0, layout.height - available), Math.max(0, (active?.y ?? 0) - available * 0.46 + lineHeight / 2));
}
