import { describe, expect, it } from 'vitest';
import {
    buildReloadQueueDiffDraft,
    buildStageQueueAddDiffDraft,
    getStageSnapshotSongDurationMs,
    resolveStageQueueIndex,
} from '@/components/app/playback/start/stageQueueDiff';
import { PlayerState, type StagePlayerQueueRequest, type StagePlayerSnapshot, type UnifiedSong } from '@/types';
import { buildStagePlayerSnapshot } from '@/utils/stagePlayerSnapshot';

// Pure unit tests for Stage queue diff, duration normalization, and queue index resolution.

const makeSong = (id: string, durationMs = 180_000): UnifiedSong => ({
    id,
    name: `Song ${id}`,
    artists: [{ id: `artist-${id}`, name: `Artist ${id}` }],
    album: { id: `album-${id}`, name: `Album ${id}`, coverUrl: `https://example.com/${id}.jpg` },
    durationMs,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
});

const makeSnapshot = (queue: UnifiedSong[], currentSong: UnifiedSong | null = queue[0] ?? null): StagePlayerSnapshot => (
    buildStagePlayerSnapshot({
        activePlaybackContext: 'main',
        isExternalPlaybackSourceActive: false,
        currentSong,
        playQueue: queue,
        playerState: PlayerState.PLAYING,
        positionMs: 1000,
        durationMs: 180_000,
        canGoPrevious: false,
        canGoNext: queue.length > 1,
        coverUrl: null,
    })
);

describe('stageQueueDiff pure helpers', () => {
    it('computes normalized durationMs from song metadata or fallback seconds', () => {
        expect(getStageSnapshotSongDurationMs(makeSong('1', 215_432.9))).toBe(215_432);
        expect(getStageSnapshotSongDurationMs(makeSong('2', 0), 123.7)).toBe(123_700);
        expect(getStageSnapshotSongDurationMs(null, -10)).toBe(0);
    });

    it('creates a reload fallback draft with empty ops', () => {
        expect(buildReloadQueueDiffDraft()).toEqual({ ops: [], requiresReload: true });
    });

    it('builds insert ops for append and insert-next queue additions', () => {
        const [a, b, c] = [makeSong('a'), makeSong('b'), makeSong('c')];

        const appendedQueue = [a, b];
        const appendSnapshot = makeSnapshot(appendedQueue, a);
        const appendDiff = buildStageQueueAddDiffDraft('append', [a], appendedQueue, [b], appendSnapshot);
        expect(appendDiff.requiresReload).toBeUndefined();
        expect(appendDiff.ops).toEqual([
            { op: 'insert', index: 1, item: appendSnapshot.queue.items[1] },
        ]);

        const insertNextQueue = [a, b, c];
        const insertNextSnapshot = makeSnapshot(insertNextQueue, a);
        const insertNextDiff = buildStageQueueAddDiffDraft('insert-next', [a], insertNextQueue, [b, c], insertNextSnapshot);
        expect(insertNextDiff.requiresReload).toBeUndefined();
        expect(insertNextDiff.ops).toEqual([
            { op: 'insert', index: 1, item: insertNextSnapshot.queue.items[1] },
            { op: 'insert', index: 2, item: insertNextSnapshot.queue.items[2] },
        ]);
    });

    it('builds move ops when affected song already exists in baseQueue at a different index', () => {
        const [a, b, c] = [makeSong('a'), makeSong('b'), makeSong('c')];
        const baseQueue = [a, b, c];
        const nextQueue = [a, c, b];
        const snapshot = makeSnapshot(nextQueue, a);

        const diff = buildStageQueueAddDiffDraft('insert-next', baseQueue, nextQueue, [c], snapshot);
        expect(diff).toEqual({
            ops: [{ op: 'move', from: 2, to: 1 }],
        });
    });

    it('falls back to requiresReload when snapshot items or resulting queue diverge', () => {
        const [a, b, c] = [makeSong('a'), makeSong('b'), makeSong('c')];
        const snapshotWithMissingItem = makeSnapshot([a], a);

        expect(buildStageQueueAddDiffDraft('append', [a], [a, b], [b], snapshotWithMissingItem)).toEqual({
            ops: [],
            requiresReload: true,
        });

        const fullSnapshot = makeSnapshot([a, b, c], a);
        expect(buildStageQueueAddDiffDraft('append', [a], [a, b, c], [b], fullSnapshot)).toEqual({
            ops: [],
            requiresReload: true,
        });
    });

    it('resolves Stage queue index by explicit index, fromIndex, or queueItemId fallback', () => {
        const [a, b, c] = [makeSong('a'), makeSong('b'), makeSong('c')];
        const queue = [a, b, c];
        const snapshot = makeSnapshot(queue, a);
        const secondItemId = snapshot.queue.items[1].queueItemId;
        const thirdItemId = snapshot.queue.items[2].queueItemId;

        const baseRequest: StagePlayerQueueRequest = { requestId: 'req-1', action: 'select' };
        expect(resolveStageQueueIndex(queue, { ...baseRequest, index: 2 })).toBe(2);
        expect(resolveStageQueueIndex(queue, { ...baseRequest, fromIndex: 1 })).toBe(1);
        expect(resolveStageQueueIndex(queue, { ...baseRequest, index: 99, queueItemId: secondItemId })).toBe(1);
        expect(resolveStageQueueIndex(queue, { ...baseRequest, fromQueueItemId: thirdItemId })).toBe(2);
        expect(resolveStageQueueIndex(queue, { ...baseRequest, queueItemId: 'missing-id' })).toBe(-1);
    });
});
