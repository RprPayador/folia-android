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

const UNTIMED_TOKEN_RE = /\r?\n|[^\S\r\n]+|[^\s]+/g;
const HORIZONTAL_WHITESPACE_RE = /^[^\S\n]+$/;
const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const CJK_RUN_RE = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af\uff00-\uffef]+|[^\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af\uff00-\uffef]+/g;
const LEADING_CLOSING_PUNCT_RE = /^([，。！？；：、）】》」』,.!?;:)\]]+)(.+)$/;

/**
 * Splits untimed subtitle text into word, whitespace, and explicit newline tokens so translations
 * wrap at word boundaries before falling back to grapheme splitting on oversized tokens.
 */
export function buildUntimedDisplayTokens(text: string): MonetDisplayToken[] {
    if (!text) return [];
    const segments: string[] = [];
    for (const match of text.matchAll(UNTIMED_TOKEN_RE)) {
        const raw = match[0];
        if (raw === '\r\n' || raw === '\n') {
            segments.push('\n');
            continue;
        }
        if (HORIZONTAL_WHITESPACE_RE.test(raw) || !CJK_CHAR_RE.test(raw)) {
            segments.push(raw);
            continue;
        }
        for (const runMatch of raw.matchAll(CJK_RUN_RE)) {
            const run = runMatch[0];
            const prevSegment = segments.at(-1);
            const leadingPunct = prevSegment && !HORIZONTAL_WHITESPACE_RE.test(prevSegment) && prevSegment !== '\n'
                ? LEADING_CLOSING_PUNCT_RE.exec(run)
                : null;
            if (leadingPunct) {
                segments[segments.length - 1] += leadingPunct[1];
                segments.push(leadingPunct[2]);
            } else {
                segments.push(run);
            }
        }
    }
    const tokens: MonetDisplayToken[] = [];
    let offset = 0;
    for (let i = 0; i < segments.length; i++) {
        const segment = segments[i];
        tokens.push({
            text: segment,
            timed: false,
            startTime: null,
            endTime: null,
            key: `translation-${i}`,
            startOffset: offset,
            endOffset: offset + segment.length,
            graphemeTimings: [],
        });
        offset += segment.length;
    }
    return tokens;
}

/**
 * Wraps at token boundaries; oversized tokens split only at grapheme boundaries, preserving their clock offsets.
 * RTL text fills each row from the right edge, so its first token sits rightmost.
 */
export function wrapLatticeTokens(tokens: MonetDisplayToken[], width: number, font: string,
    lineHeight: number, measure: MeasureText, translation = false, rtl = false): LyricPiece[] {
    const pieces: LyricPiece[] = [];
    let x = 0, row = 0;
    let pendingSpaces: { token: MonetDisplayToken; width: number }[] = [];
    let pendingSpaceWidth = 0;
    const clearPendingSpaces = () => {
        pendingSpaces = [];
        pendingSpaceWidth = 0;
    };
    const pushUntimedPiece = (token: MonetDisplayToken, text: string, pieceWidth: number, tokenOffset: number) => {
        pieces.push({
            text,
            x: rtl ? width - x - pieceWidth : x,
            y: row * lineHeight,
            width: pieceWidth,
            row,
            token,
            offsets: [0, pieceWidth],
            tokenOffset,
            translation,
            rtl,
        });
        x += pieceWidth;
    };
    for (const token of tokens) {
        const hasNewline = token.text.includes('\n');
        // Untimed tokens (e.g. translation subtitles) never sweep grapheme-by-grapheme, so avoid
        // O(N) prefix measuring upfront and bisect only when a line actually wraps.
        if (!token.timed) {
            if (translation) {
                if (token.text === '\n') {
                    clearPendingSpaces();
                    row++;
                    x = 0;
                    continue;
                }
                if (!hasNewline && HORIZONTAL_WHITESPACE_RE.test(token.text)) {
                    if (x > 0) {
                        const spaceWidth = measure(token.text, font).width;
                        pendingSpaces.push({ token, width: spaceWidth });
                        pendingSpaceWidth += spaceWidth;
                    }
                    continue;
                }
                if (!hasNewline) {
                    const fullWidth = measure(token.text, font).width;
                    if (x > 0 && x + pendingSpaceWidth + fullWidth > width) {
                        clearPendingSpaces();
                        row++;
                        x = 0;
                    }
                    if (x + pendingSpaceWidth + fullWidth <= width) {
                        for (const pending of pendingSpaces) {
                            pushUntimedPiece(pending.token, pending.token.text, pending.width, 0);
                        }
                        clearPendingSpaces();
                        if (token.text.length > 0) {
                            pushUntimedPiece(token, token.text, fullWidth, 0);
                        }
                        continue;
                    }
                }
                clearPendingSpaces();
            } else {
                const fullWidth = hasNewline ? 0 : measure(token.text, font).width;
                if (!hasNewline && x > 0 && x + fullWidth > width) { row++; x = 0; }
                if (!hasNewline && x + fullWidth <= width) {
                    if (token.text.length > 0) {
                        pushUntimedPiece(token, token.text, fullWidth, 0);
                    }
                    continue;
                }
            }
            const glyphs = splitMonetGraphemes(token.text);
            let first = 0;
            let consumedWidth = 0;
            while (first < glyphs.length) {
                if (glyphs[first] === '\n') { row++; x = 0; first++; continue; }
                let segmentEnd = first + 1;
                while (segmentEnd < glyphs.length && glyphs[segmentEnd] !== '\n') segmentEnd++;
                const fitted = fitGraphemeSpan(glyphs, first, segmentEnd, Math.max(0, width - x), font, measure);
                pushUntimedPiece(token, fitted.text, fitted.width, consumedWidth);
                consumedWidth += fitted.width;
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
    const subTokens = translation ? buildUntimedDisplayTokens(translation) : [];
    const sub = subTokens.length > 0
        ? wrapLatticeTokens(subTokens, width, type.translationFont, type.translationLineHeight, measure, true,
            resolveLyricTextDirection(translation ?? '') === 'rtl')
            .filter(piece => piece.row < 2)
        : [];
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
