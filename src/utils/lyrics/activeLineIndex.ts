import type { LyricData } from '../../types';

// WeakMap-backed read-only time index and O(1) validity-interval cache for findLatestActiveLineIndex.

interface ActiveLineIndex {
    length: number;
    isSortedByStart: boolean;
    startTimes: Float64Array;
    effectiveEnds: Float64Array;
    prefixMaxEnd: Float64Array;
    hasCache: boolean;
    lastIndex: number;
    minTime: number;
    minInclusive: boolean;
    maxTime: number;
    maxInclusive: boolean;
}

const EMPTY_FLOAT64 = new Float64Array(0);
const activeLineIndexCache = new WeakMap<LyricData['lines'], ActiveLineIndex>();

const createUnsortedIndex = (length: number): ActiveLineIndex => ({
    length,
    isSortedByStart: false,
    startTimes: EMPTY_FLOAT64,
    effectiveEnds: EMPTY_FLOAT64,
    prefixMaxEnd: EMPTY_FLOAT64,
    hasCache: false,
    lastIndex: -1,
    minTime: Infinity,
    minInclusive: false,
    maxTime: -Infinity,
    maxInclusive: false,
});

type MaybeSparseLines = readonly (LyricData['lines'][number] | undefined)[];

// Original reverse linear scan used as a safe fallback for unsorted or sparse lyric arrays.
const findLatestActiveLineIndexLinear = (lines: MaybeSparseLines, time: number): number => {
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index];
        if (!line || time < line.startTime) {
            continue;
        }
        if (time <= (line.renderHints?.renderEndTime ?? line.endTime)) {
            return index;
        }
    }
    return -1;
};

// Precomputes startTimes, effectiveEnds, and prefixMaxEnd in a single O(L) pass.
const buildActiveLineIndex = (lines: MaybeSparseLines): ActiveLineIndex => {
    const length = lines.length;
    const startTimes = new Float64Array(length);
    const effectiveEnds = new Float64Array(length);
    const prefixMaxEnd = new Float64Array(length);

    let prevStart = -Infinity;
    let runningMaxEnd = -Infinity;

    for (let i = 0; i < length; i += 1) {
        const line = lines[i];
        if (!line) {
            return createUnsortedIndex(length);
        }
        const startTime = line.startTime;
        const effectiveEnd = line.renderHints?.renderEndTime ?? line.endTime;
        if (!Number.isFinite(startTime) || Number.isNaN(effectiveEnd) || startTime < prevStart) {
            return createUnsortedIndex(length);
        }
        startTimes[i] = startTime;
        effectiveEnds[i] = effectiveEnd;
        if (effectiveEnd > runningMaxEnd) {
            runningMaxEnd = effectiveEnd;
        }
        prefixMaxEnd[i] = runningMaxEnd;
        prevStart = startTime;
    }

    return {
        length,
        isSortedByStart: true,
        startTimes,
        effectiveEnds,
        prefixMaxEnd,
        hasCache: false,
        lastIndex: -1,
        minTime: Infinity,
        minInclusive: false,
        maxTime: -Infinity,
        maxInclusive: false,
    };
};

// Returns the largest index u with startTimes[u] <= time, or -1 if time < startTimes[0].
const findUpperBound = (startTimes: Float64Array, time: number): number => {
    let low = 0;
    let high = startTimes.length - 1;
    let result = -1;

    while (low <= high) {
        const mid = (low + high) >>> 1;
        if (startTimes[mid] <= time) {
            result = mid;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }

    return result;
};

const isTimeInCachedInterval = (index: ActiveLineIndex, time: number): boolean => {
    if (!index.hasCache) {
        return false;
    }
    const aboveMin = index.minInclusive ? time >= index.minTime : time > index.minTime;
    if (!aboveMin) {
        return false;
    }
    return index.maxInclusive ? time <= index.maxTime : time < index.maxTime;
};

const updateCache = (
    index: ActiveLineIndex,
    lastIndex: number,
    minTime: number,
    minInclusive: boolean,
    maxTime: number,
    maxInclusive: boolean,
): void => {
    index.hasCache = true;
    index.lastIndex = lastIndex;
    index.minTime = minTime;
    index.minInclusive = minInclusive;
    index.maxTime = maxTime;
    index.maxInclusive = maxInclusive;
};

// Finds the latest active lyric line index at `time`, using O(1) interval caching and O(log L) binary search.
export const findLatestActiveLineIndex = (lines: LyricData['lines'], time: number): number => {
    const length = lines.length;
    if (length === 0 || !Number.isFinite(time)) {
        return -1;
    }

    let index = activeLineIndexCache.get(lines);
    if (!index || index.length !== length) {
        index = buildActiveLineIndex(lines);
        activeLineIndexCache.set(lines, index);
    }

    if (!index.isSortedByStart) {
        return findLatestActiveLineIndexLinear(lines, time);
    }

    if (isTimeInCachedInterval(index, time)) {
        return index.lastIndex;
    }

    const { startTimes, effectiveEnds, prefixMaxEnd } = index;
    const upperBound = findUpperBound(startTimes, time);
    if (upperBound < 0) {
        updateCache(index, -1, -Infinity, false, startTimes[0], false);
        return -1;
    }

    const nextStart = upperBound + 1 < length ? startTimes[upperBound + 1] : Infinity;
    if (prefixMaxEnd[upperBound] < time) {
        updateCache(index, -1, prefixMaxEnd[upperBound], false, nextStart, false);
        return -1;
    }

    let skippedMaxEnd = -Infinity;
    for (let i = upperBound; i >= 0; i -= 1) {
        if (prefixMaxEnd[i] < time) {
            break;
        }
        const effectiveEnd = effectiveEnds[i];
        if (time <= effectiveEnd) {
            const startTime = startTimes[i];
            const minTime = skippedMaxEnd >= startTime ? skippedMaxEnd : startTime;
            const minInclusive = skippedMaxEnd < startTime;
            const maxTime = effectiveEnd < nextStart ? effectiveEnd : nextStart;
            const maxInclusive = effectiveEnd < nextStart;
            updateCache(index, i, minTime, minInclusive, maxTime, maxInclusive);
            return i;
        }
        if (effectiveEnd > skippedMaxEnd) {
            skippedMaxEnd = effectiveEnd;
        }
    }

    updateCache(index, -1, prefixMaxEnd[upperBound], false, nextStart, false);
    return -1;
};
