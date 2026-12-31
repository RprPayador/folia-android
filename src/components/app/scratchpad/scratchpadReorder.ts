// src/components/app/scratchpad/scratchpadReorder.ts
// Pure helpers for computing discrete keyboard and single-pointer reorder targets within a scratchpad group.

export type GroupMoveTarget = {
    orderedKeys: string[];
    targetIndex: number;
    /** 1-based index of the first moved item after applying the move. */
    position: number;
    total: number;
};

/**
 * Computes the insertion index among the remaining (non-moving) entries of a group
 * when shifting the moving selection by `delta` slots (negative = earlier, positive = later).
 * Returns null if the move would not change the group's order.
 */
export const computeGroupMoveTarget = (
    groupKeys: readonly string[],
    movingKeys: ReadonlySet<string>,
    delta: number,
): GroupMoveTarget | null => {
    if (delta === 0 || groupKeys.length < 2 || movingKeys.size === 0) return null;

    const orderedKeys: string[] = [];
    const remaining: string[] = [];
    let firstRemainingBefore = -1;
    let lastRemainingBefore = 0;

    for (const key of groupKeys) {
        if (movingKeys.has(key)) {
            if (firstRemainingBefore === -1) firstRemainingBefore = remaining.length;
            lastRemainingBefore = remaining.length;
            orderedKeys.push(key);
        } else {
            remaining.push(key);
        }
    }

    if (orderedKeys.length === 0 || remaining.length === 0) return null;

    const targetIndex = delta < 0
        ? Math.max(0, firstRemainingBefore + delta)
        : Math.min(remaining.length, lastRemainingBefore + delta);

    const nextOrder = [
        ...remaining.slice(0, targetIndex),
        ...orderedKeys,
        ...remaining.slice(targetIndex),
    ];

    let changed = false;
    for (let index = 0; index < groupKeys.length; index += 1) {
        if (nextOrder[index] !== groupKeys[index]) {
            changed = true;
            break;
        }
    }
    if (!changed) return null;

    return {
        orderedKeys,
        targetIndex,
        position: targetIndex + 1,
        total: groupKeys.length,
    };
};

export const canMoveSelectionInGroup = (
    groupKeys: readonly string[],
    movingKeys: ReadonlySet<string>,
    delta: number,
): boolean => computeGroupMoveTarget(groupKeys, movingKeys, delta) !== null;
