import type { Line, LyricBackgroundVocal, SubtitleContentMode } from '../../types';
import { resolveLyricAlternateText, resolveSubtitleContentMode } from '../../utils/lyrics/alternateText';

// src/components/visualizer/harmonyRuntime.ts
// Builds the small discrete state used by the shared top harmony overlay.

export type HarmonyTokenStatus = 'waiting' | 'active' | 'passed' | 'static';

export interface HarmonyDisplayToken {
    key: string;
    text: string;
    status: HarmonyTokenStatus;
}

export interface ActiveHarmonyLine {
    key: string;
    vocal: LyricBackgroundVocal;
    tokens: HarmonyDisplayToken[];
}

export interface HarmonySnapshot {
    signature: string;
    lines: ActiveHarmonyLine[];
}

export const EMPTY_HARMONY_SNAPSHOT: HarmonySnapshot = { signature: '', lines: [] };

interface StaticTokenTemplate {
    kind: 'static';
    token: HarmonyDisplayToken;
}

interface WordTokenTemplate {
    kind: 'word';
    key: string;
    text: string;
    startTime: number;
    endTime: number;
    waitingToken: HarmonyDisplayToken;
    activeToken: HarmonyDisplayToken;
    passedToken: HarmonyDisplayToken;
}

type TokenTemplate = StaticTokenTemplate | WordTokenTemplate;

interface PrecomputedVocal {
    vocal: LyricBackgroundVocal;
    startTime: number;
    endTime: number;
    keyPrefix: string;
    templates: TokenTemplate[];
    fallbackTokens: HarmonyDisplayToken[] | null;
}

interface HarmonyTimeline {
    entries: PrecomputedVocal[];
    // Monotonic validity window for the cached snapshot.
    hasCached: boolean;
    minTime: number;
    minInclusive: boolean;
    maxTime: number;
    maxInclusive: boolean;
    cachedSnapshot: HarmonySnapshot;
    // Lower-bound index hint into `entries` where active vocals can start.
    cursorIndex: number;
}

const timelineCache = new WeakMap<LyricBackgroundVocal[], HarmonyTimeline>();
const singleVocalArrayCache = new WeakMap<LyricBackgroundVocal, LyricBackgroundVocal[]>();

export const getLineBackgroundVocals = (line: Line | null | undefined): LyricBackgroundVocal[] => {
    if (!line) {
        return [];
    }
    if (line.backgroundVocals?.length) {
        return line.backgroundVocals;
    }
    if (!line.backgroundVocal) {
        return [];
    }
    let cached = singleVocalArrayCache.get(line.backgroundVocal);
    if (!cached) {
        cached = [line.backgroundVocal];
        singleVocalArrayCache.set(line.backgroundVocal, cached);
    }
    return cached;
};

export const getLyricsBackgroundVocals = (lines: Line[]): LyricBackgroundVocal[] =>
    lines
        .flatMap(line => getLineBackgroundVocals(line))
        .sort((left, right) => left.startTime - right.startTime || left.endTime - right.endTime);

// The top harmony overlay keeps a single alternate row; under the 'both' option
// resolveLyricAlternateText collapses to translation, same as the single-track modes.
export const resolveHarmonyAlternateText = (
    vocal: LyricBackgroundVocal,
    subtitleContentMode: SubtitleContentMode | undefined,
    legacyShowTranslation = true,
): string | null => resolveLyricAlternateText(
    vocal,
    resolveSubtitleContentMode(subtitleContentMode, legacyShowTranslation),
);

const buildTokenTemplates = (vocal: LyricBackgroundVocal): { templates: TokenTemplate[]; fallbackTokens: HarmonyDisplayToken[] | null } => {
    if (vocal.words.length === 0) {
        return {
            templates: [],
            fallbackTokens: [{ key: 'full', text: vocal.text, status: 'active' }],
        };
    }

    const templates: TokenTemplate[] = [];
    let cursor = 0;
    for (let index = 0; index < vocal.words.length; index += 1) {
        const word = vocal.words[index];
        const matchIndex = vocal.text.indexOf(word.text, cursor);
        if (matchIndex < 0) {
            continue;
        }
        if (matchIndex > cursor) {
            templates.push({
                kind: 'static',
                token: {
                    key: `static-${cursor}`,
                    text: vocal.text.slice(cursor, matchIndex),
                    status: 'static',
                },
            });
        }
        const key = `word-${index}-${word.startTime}`;
        templates.push({
            kind: 'word',
            key,
            text: word.text,
            startTime: word.startTime,
            endTime: word.endTime,
            waitingToken: { key, text: word.text, status: 'waiting' },
            activeToken: { key, text: word.text, status: 'active' },
            passedToken: { key, text: word.text, status: 'passed' },
        });
        cursor = matchIndex + word.text.length;
    }

    if (cursor < vocal.text.length) {
        templates.push({
            kind: 'static',
            token: {
                key: `static-${cursor}`,
                text: vocal.text.slice(cursor),
                status: 'static',
            },
        });
    }

    if (templates.length === 0) {
        return {
            templates: [],
            fallbackTokens: [{ key: 'full', text: vocal.text, status: 'active' }],
        };
    }

    return { templates, fallbackTokens: null };
};

const getOrCreateTimeline = (vocals: LyricBackgroundVocal[]): HarmonyTimeline => {
    let timeline = timelineCache.get(vocals);
    if (timeline) {
        return timeline;
    }

    const filtered: LyricBackgroundVocal[] = [];
    for (let i = 0; i < vocals.length; i += 1) {
        const vocal = vocals[i];
        if (vocal.text.trim()) {
            filtered.push(vocal);
        }
    }
    filtered.sort((left, right) => left.startTime - right.startTime || left.endTime - right.endTime);

    const entries: PrecomputedVocal[] = filtered.map(vocal => {
        const { templates, fallbackTokens } = buildTokenTemplates(vocal);
        return {
            vocal,
            startTime: vocal.startTime,
            endTime: vocal.endTime,
            keyPrefix: `${vocal.startTime}-${vocal.endTime}-${vocal.text}-`,
            templates,
            fallbackTokens,
        };
    });

    timeline = {
        entries,
        hasCached: false,
        minTime: Infinity,
        minInclusive: false,
        maxTime: -Infinity,
        maxInclusive: false,
        cachedSnapshot: EMPTY_HARMONY_SNAPSHOT,
        cursorIndex: 0,
    };
    timelineCache.set(vocals, timeline);
    return timeline;
};

const isWithinCachedWindow = (timeline: HarmonyTimeline, currentTime: number): boolean => {
    if (!timeline.hasCached) return false;
    const aboveMin = timeline.minInclusive
        ? currentTime >= timeline.minTime
        : currentTime > timeline.minTime;
    if (!aboveMin) return false;
    return timeline.maxInclusive
        ? currentTime <= timeline.maxTime
        : currentTime < timeline.maxTime;
};

// Keeps untimed punctuation and whitespace from the original display text while mapping timed words by offset.
const resolveEntryTokensAndBounds = (
    entry: PrecomputedVocal,
    currentTime: number,
    bounds: { minTime: number; minInclusive: boolean; maxTime: number; maxInclusive: boolean },
): { tokens: HarmonyDisplayToken[]; statusSignature: string } => {
    if (entry.fallbackTokens) {
        return { tokens: entry.fallbackTokens, statusSignature: 'active' };
    }

    const { templates } = entry;
    const tokens: HarmonyDisplayToken[] = new Array(templates.length);
    let statusSignature = '';

    for (let i = 0; i < templates.length; i += 1) {
        const tpl = templates[i];
        let token: HarmonyDisplayToken;
        if (tpl.kind === 'static') {
            token = tpl.token;
        } else if (currentTime < tpl.startTime) {
            token = tpl.waitingToken;
            // Valid while currentTime < tpl.startTime
            if (tpl.startTime < bounds.maxTime || (tpl.startTime === bounds.maxTime && bounds.maxInclusive)) {
                bounds.maxTime = tpl.startTime;
                bounds.maxInclusive = false;
            }
        } else if (currentTime <= tpl.endTime) {
            token = tpl.activeToken;
            // Valid while tpl.startTime <= currentTime <= tpl.endTime
            if (tpl.startTime > bounds.minTime) {
                bounds.minTime = tpl.startTime;
                bounds.minInclusive = true;
            }
            if (tpl.endTime < bounds.maxTime) {
                bounds.maxTime = tpl.endTime;
                bounds.maxInclusive = true;
            }
        } else {
            token = tpl.passedToken;
            // Valid while currentTime > tpl.endTime
            if (tpl.endTime > bounds.minTime || (tpl.endTime === bounds.minTime && bounds.minInclusive)) {
                bounds.minTime = tpl.endTime;
                bounds.minInclusive = false;
            }
        }
        tokens[i] = token;
        statusSignature = i === 0 ? token.status : `${statusSignature},${token.status}`;
    }

    return { tokens, statusSignature };
};

export const resolveHarmonySnapshotFromVocals = (
    vocals: LyricBackgroundVocal[],
    currentTime: number,
): HarmonySnapshot => {
    if (vocals.length === 0) {
        return EMPTY_HARMONY_SNAPSHOT;
    }

    const timeline = getOrCreateTimeline(vocals);
    const { entries } = timeline;
    if (entries.length === 0) {
        return EMPTY_HARMONY_SNAPSHOT;
    }

    if (isWithinCachedWindow(timeline, currentTime)) {
        return timeline.cachedSnapshot;
    }

    // Invalidate monotonic cursor on backward seeks so we never miss an earlier overlapping vocal.
    let startIdx = timeline.cursorIndex;
    if (!timeline.hasCached || currentTime < timeline.minTime || (currentTime === timeline.minTime && !timeline.minInclusive)) {
        startIdx = 0;
    }

    const bounds = {
        minTime: -Infinity,
        minInclusive: true,
        maxTime: Infinity,
        maxInclusive: true,
    };

    // Tightest lower bound from entries before startIdx (already ended before currentTime).
    // If startIdx > 0, check entries from 0 to startIdx only if needed — actually we track cursorIndex
    // as the first entry whose endTime >= currentTime (all entries < cursorIndex have endTime < currentTime).
    // To keep minTime exact for backward-seek detection, record the max endTime among skipped entries.
    let nextCursorIndex = startIdx;
    let cursorAdvanced = true;
    const lines: ActiveHarmonyLine[] = [];
    let signature = '';

    // Include max endTime of entries before startIdx if we started from cursorIndex > 0.
    // Wait: if currentTime moved forward from previous minTime, any entry < startIdx had endTime < prevTime <= currentTime,
    // so minTime >= prevMaxTime is safe, or simply start from startIdx and clamp minTime to the previous boundary.
    if (startIdx > 0) {
        // Every entry < startIdx already ended strictly before the previous window's lower bound,
        // so clamping minTime to max(bounds.minTime, prevBoundary) preserves exact validity.
        if (timeline.maxTime < currentTime || (timeline.maxTime === currentTime && !timeline.maxInclusive)) {
            bounds.minTime = timeline.maxTime;
            bounds.minInclusive = !timeline.maxInclusive;
        } else {
            // Fallback: rescan from 0 to guarantee exactness.
            startIdx = 0;
            nextCursorIndex = 0;
        }
    }

    for (let i = startIdx; i < entries.length; i += 1) {
        const entry = entries[i];
        if (entry.startTime > currentTime) {
            // Entries are sorted by startTime, so no subsequent entry can be active.
            // Valid while currentTime < entry.startTime
            if (entry.startTime < bounds.maxTime || (entry.startTime === bounds.maxTime && bounds.maxInclusive)) {
                bounds.maxTime = entry.startTime;
                bounds.maxInclusive = false;
            }
            break;
        }

        if (entry.endTime < currentTime) {
            // Entry has ended before currentTime: valid while currentTime > entry.endTime
            if (entry.endTime > bounds.minTime || (entry.endTime === bounds.minTime && bounds.minInclusive)) {
                bounds.minTime = entry.endTime;
                bounds.minInclusive = false;
            }
            if (cursorAdvanced) {
                nextCursorIndex = i + 1;
            }
            continue;
        }

        // Entry is active: entry.startTime <= currentTime <= entry.endTime
        cursorAdvanced = false;
        if (entry.startTime > bounds.minTime) {
            bounds.minTime = entry.startTime;
            bounds.minInclusive = true;
        }
        if (entry.endTime < bounds.maxTime) {
            bounds.maxTime = entry.endTime;
            bounds.maxInclusive = true;
        }

        const activeIndex = lines.length;
        const key = `${entry.keyPrefix}${activeIndex}`;
        const { tokens, statusSignature } = resolveEntryTokensAndBounds(entry, currentTime, bounds);
        lines.push({
            key,
            vocal: entry.vocal,
            tokens,
        });
        const entrySig = `${key}:${statusSignature}`;
        signature = activeIndex === 0 ? entrySig : `${signature}|${entrySig}`;
    }

    const snapshot = lines.length === 0 ? EMPTY_HARMONY_SNAPSHOT : { signature, lines };
    timeline.hasCached = true;
    timeline.minTime = bounds.minTime;
    timeline.minInclusive = bounds.minInclusive;
    timeline.maxTime = bounds.maxTime;
    timeline.maxInclusive = bounds.maxInclusive;
    timeline.cachedSnapshot = snapshot;
    timeline.cursorIndex = nextCursorIndex;

    return snapshot;
};

export const resolveHarmonySnapshot = (
    line: Line | null | undefined,
    currentTime: number,
): HarmonySnapshot => resolveHarmonySnapshotFromVocals(getLineBackgroundVocals(line), currentTime);
