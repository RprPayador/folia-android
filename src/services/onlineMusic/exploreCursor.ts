// src/services/onlineMusic/exploreCursor.ts
// Shared pure cursor-guard and key-based deduplication helpers for cross-platform explore section pagination.

/**
 * Guards section pagination against self-looping cursors: returns `undefined`
 * when the upstream cursor is missing or repeats the current cursor.
 */
export const resolveNextSectionCursor = (
    currentCursor: string | undefined,
    returnedCursor: string | undefined,
): string | undefined => {
    if (!returnedCursor || returnedCursor === currentCursor) return undefined;
    return returnedCursor;
};

/**
 * Appends incoming entries whose keys are not already present in `existing`
 * (or earlier in `incoming`), preserving the original order.
 */
export const mergeUniqueByKey = <T>(
    existing: readonly T[],
    incoming: readonly T[],
    getKey: (item: T) => string,
): T[] => {
    if (incoming.length === 0) return existing.slice();
    const seen = new Set<string>();
    for (const item of existing) {
        seen.add(getKey(item));
    }
    const added: T[] = [];
    for (const item of incoming) {
        const key = getKey(item);
        if (seen.has(key)) continue;
        seen.add(key);
        added.push(item);
    }
    return added.length > 0 ? [...existing, ...added] : existing.slice();
};
