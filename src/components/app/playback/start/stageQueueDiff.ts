import { getProviderSongMetadata } from '../../../../services/onlineMusic/songMetadata';
import type {
    QueueAddBehavior,
    SongResult,
    StagePlayerQueueDiffOp,
    StagePlayerQueueRequest,
    StagePlayerSnapshot,
} from '../../../../types';
import { getPlaybackSongKey } from '../../../../utils/appPlaybackGuards';
import { queueIndexOf } from '../../../../utils/playbackNeighbors';
import { resolveStagePlayerQueueItemIndex } from '../../../../utils/stagePlayerSnapshot';

// Pure queue-diff and index-resolution helpers for the Electron Stage IPC bridge.

export type StagePlayerQueueDiffDraft = {
    ops: StagePlayerQueueDiffOp[];
    requiresReload?: true;
};

export type StageQueueMutationSummary = {
    changed: boolean;
    affectedCount: number;
    deduplicated: boolean;
};

export type StageExternalAppendResult = StageQueueMutationSummary & {
    currentSong?: SongResult | null;
    baseQueue: SongResult[];
    queue?: SongResult[];
    affectedSongs: SongResult[];
    addBehavior: QueueAddBehavior;
    diff: StagePlayerQueueDiffDraft;
};

export type StagePlayerQueueResultData = Partial<StageQueueMutationSummary> & {
    diff: StagePlayerQueueDiffDraft;
};

export const getStageSnapshotSongDurationMs = (song: SongResult | null, fallbackSec = 0): number => {
    return Math.max(0, Math.floor(getProviderSongMetadata(song).durationMs || fallbackSec * 1000 || 0));
};

export const buildReloadQueueDiffDraft = (): StagePlayerQueueDiffDraft => ({
    ops: [],
    requiresReload: true,
});

/** Computes incremental insert/move diff ops for Stage queue additions, falling back to reload on mismatch. */
export const buildStageQueueAddDiffDraft = (
    action: 'append' | 'insert-next',
    baseQueue: SongResult[],
    nextQueue: SongResult[],
    affectedSongs: SongResult[],
    snapshot: StagePlayerSnapshot,
): StagePlayerQueueDiffDraft => {
    const workingQueue = [...baseQueue];
    const ops: StagePlayerQueueDiffOp[] = [];
    const orderedAffectedSongs = action === 'append' ? [...affectedSongs].reverse() : affectedSongs;

    for (const song of orderedAffectedSongs) {
        const targetIndex = queueIndexOf(nextQueue, song);
        if (targetIndex < 0 || targetIndex > workingQueue.length) {
            return buildReloadQueueDiffDraft();
        }

        const currentIndex = queueIndexOf(workingQueue, song);
        if (currentIndex < 0) {
            const item = snapshot.queue.items.at(targetIndex);
            if (!item) {
                return buildReloadQueueDiffDraft();
            }
            ops.push({ op: 'insert', index: targetIndex, item });
            workingQueue.splice(targetIndex, 0, song);
            continue;
        }

        if (currentIndex !== targetIndex) {
            const [movedSong] = workingQueue.splice(currentIndex, 1);
            workingQueue.splice(targetIndex, 0, movedSong);
            ops.push({ op: 'move', from: currentIndex, to: targetIndex });
        }
    }

    const matchesNextQueue = workingQueue.length === nextQueue.length
        && workingQueue.every((song, index) => {
            const targetSong = nextQueue.at(index);
            return targetSong !== undefined && getPlaybackSongKey(song) === getPlaybackSongKey(targetSong);
        });
    return matchesNextQueue ? { ops } : buildReloadQueueDiffDraft();
};

/** Resolves a Stage queue request's target index from explicit numeric indexes or queueItemId. */
export const resolveStageQueueIndex = (queue: SongResult[], request: StagePlayerQueueRequest): number => {
    const requestedIndex = typeof request.index === 'number' && Number.isInteger(request.index)
        ? request.index
        : request.fromIndex;
    if (typeof requestedIndex === 'number' && Number.isInteger(requestedIndex) && requestedIndex >= 0 && requestedIndex < queue.length) {
        return requestedIndex;
    }

    return resolveStagePlayerQueueItemIndex(queue, request.queueItemId || request.fromQueueItemId);
};
