import { useCallback, useEffect } from 'react';
import type { RefObject } from 'react';
import { getElectronBridge } from '../../../../platform/runtime';
import { omni } from '../../../../services/onlineMusic/omni';
import { isSongUnavailable } from '../../../../services/onlineMusic/songAvailability';
import { getProviderSongMetadata } from '../../../../services/onlineMusic/songMetadata';
import { refreshPrefetchAfterQueueEdit } from '../../../../services/prefetchService';
import { wholeQueueWritesSoFar } from '../../../../services/wholeQueueWrites';
import { currentTime } from '../../../../stores/motionSignals';
import { useAudioSettingsStore } from '../../../../stores/useAudioSettingsStore';
import { setPlayQueue, usePlaybackStore } from '../../../../stores/usePlaybackStore';
import type {
    SongResult,
    StageExternalPlayRequest,
    StagePlayerQueueRequest,
    StagePlayerSnapshot,
} from '../../../../types';
import type { PlaybackNavigationOptions } from '../../../../types/appPlayback';
import type { MediaId } from '../../../../types/onlineMusic';
import { getPlaybackSongKey } from '../../../../utils/appPlaybackGuards';
import { errorMessage } from '../../../../utils/errorText';
import { resolvePlaybackNeighbors } from '../../../../utils/playbackNeighbors';
import { applyQueueAddBehavior } from '../../../../utils/queueAddBehavior';
import { moveQueueItem } from '../../../../utils/queueReorder';
import { buildStagePlayerSnapshot } from '../../../../utils/stagePlayerSnapshot';
import { isQueueSongPlayable } from '../playableSong';
import {
    buildReloadQueueDiffDraft,
    buildStageQueueAddDiffDraft,
    getStageSnapshotSongDurationMs,
    resolveStageQueueIndex,
    type StageExternalAppendResult,
    type StagePlayerQueueDiffDraft,
    type StagePlayerQueueResultData,
    type StageQueueMutationSummary,
} from './stageQueueDiff';
import type { AppendOnlineSongsResult } from './usePlaybackQueueOperations';

// Electron Stage IPC bridge for external play requests and incremental queue synchronization.

export type UseStageQueueBridgeParams = {
    isNowPlayingStageActive: boolean;
    userId?: MediaId;
    audioRef: RefObject<HTMLAudioElement | null>;
    persistLastPlaybackCache: (song: SongResult | null, queue: SongResult[]) => Promise<void>;
    appendOnlineSongsToMainQueue: (songs: SongResult[], options?: { suppressToast?: boolean }) => AppendOnlineSongsResult;
    playSong: (
        requestedSong: SongResult,
        queue?: SongResult[],
        isFmCall?: boolean,
        options?: PlaybackNavigationOptions,
    ) => Promise<void>;
};

export function useStageQueueBridge({
    isNowPlayingStageActive,
    userId,
    audioRef,
    persistLastPlaybackCache,
    appendOnlineSongsToMainQueue,
    playSong,
}: UseStageQueueBridgeParams) {
    const audioQuality = useAudioSettingsStore(state => state.audioQuality);
    const loopMode = useAudioSettingsStore(state => state.loopMode);
    const activePlaybackContext = usePlaybackStore(state => state.activePlaybackContext);
    const currentSong = usePlaybackStore(state => state.currentSong);
    const playQueue = usePlaybackStore(state => state.playQueue);
    const playerState = usePlaybackStore(state => state.playerState);
    const isFmMode = usePlaybackStore(state => state.isFmMode);

    const buildStageQueueOperationSnapshot = useCallback((
        nextCurrentSong: SongResult | null,
        nextQueue: SongResult[],
    ): StagePlayerSnapshot => {
        const neighbors = resolvePlaybackNeighbors({
            playQueue: nextQueue,
            currentSong: nextCurrentSong,
            loopMode,
            isFmMode,
            isStageActive: isNowPlayingStageActive,
            isPlayable: isQueueSongPlayable,
        });
        const audioElement = audioRef.current;
        const audioCurrentTimeSec = Number.isFinite(audioElement?.currentTime) ? audioElement?.currentTime ?? 0 : currentTime.get();
        const audioDurationSec = Number.isFinite(audioElement?.duration) && (audioElement?.duration ?? 0) > 0
            ? audioElement?.duration ?? 0
            : 0;
        const fallbackDurationMs = getStageSnapshotSongDurationMs(nextCurrentSong, audioDurationSec);

        return buildStagePlayerSnapshot({
            activePlaybackContext,
            isExternalPlaybackSourceActive: isNowPlayingStageActive,
            currentSong: nextCurrentSong,
            playQueue: nextQueue,
            playerState,
            positionMs: Math.max(0, Math.floor(audioCurrentTimeSec * 1000)),
            durationMs: fallbackDurationMs,
            canGoPrevious: neighbors.prev.canGo,
            canGoNext: neighbors.next.canGo,
            coverUrl: getProviderSongMetadata(nextCurrentSong).coverUrl || null,
        });
    }, [activePlaybackContext, audioRef, isFmMode, isNowPlayingStageActive, loopMode, playerState]);

    // The Stage API names the song's provider (a bare numeric id is a song of its local service).
    const handleStageExternalPlayRequest = useCallback(async (request: StageExternalPlayRequest) => {
        const electronBridge = getElectronBridge();
        try {
            const song = await omni.getSongDetail(request.providerId, request.songId);
            if (!song) {
                throw new Error(`Song ${request.providerId}:${request.songId} was not found.`);
            }

            let actionData: StageExternalAppendResult | undefined;
            let baseSnapshot: StagePlayerSnapshot | undefined;
            let snapshot: StagePlayerSnapshot | undefined;
            if (request.appendToQueue) {
                const appended = appendOnlineSongsToMainQueue([song], { suppressToast: true });
                const snapshotCurrentSong = appended.currentSong ?? currentSong;
                const snapshotBaseQueue = appended.baseQueue;
                const snapshotNextQueue = appended.queue ?? playQueue;
                baseSnapshot = buildStageQueueOperationSnapshot(snapshotCurrentSong, snapshotBaseQueue);
                snapshot = buildStageQueueOperationSnapshot(snapshotCurrentSong, snapshotNextQueue);
                actionData = {
                    ...appended,
                    diff: buildStageQueueAddDiffDraft(
                        appended.addBehavior === 'next' ? 'insert-next' : 'append',
                        snapshotBaseQueue,
                        appended.queue ?? [],
                        appended.affectedSongs,
                        snapshot,
                    ),
                };
            } else {
                await playSong(song, [song], false, { shouldNavigateToPlayer: true });
            }
            await electronBridge?.completeStageExternalPlayRequest({
                requestId: request.requestId,
                ok: true,
                result: actionData,
                baseSnapshot,
                snapshot,
            });
        } catch (error) {
            console.warn('[Stage] Failed to handle external play request', error);
            await electronBridge?.completeStageExternalPlayRequest({
                requestId: request.requestId,
                ok: false,
                error: errorMessage(error),
            });
        }
    }, [appendOnlineSongsToMainQueue, buildStageQueueOperationSnapshot, currentSong, playQueue, playSong]);

    const loadStageQueueSongs = useCallback(async (request: StagePlayerQueueRequest) => {
        const refs = Array.isArray(request.songs) ? request.songs : [];
        if (refs.length === 0) {
            throw new Error('Queue append requires songId or songIds.');
        }

        // Each song is asked of its own provider, so one request can queue songs of several.
        const songs: SongResult[] = [];
        for (const { providerId, songId } of refs) {
            const song = await omni.getSongDetail(providerId, songId);
            if (song && !isSongUnavailable(song)) {
                songs.push(song);
            }
        }

        if (songs.length === 0) {
            throw new Error('No queueable songs were found.');
        }

        return songs;
    }, []);

    const handleStagePlayerQueueRequest = useCallback(async (request: StagePlayerQueueRequest) => {
        const electronBridge = getElectronBridge();
        const complete = async (
            ok: boolean,
            error?: unknown,
            result?: StagePlayerQueueResultData,
            snapshot?: StagePlayerSnapshot,
        ) => {
            await electronBridge?.completeStagePlayerQueueRequest({
                requestId: request.requestId,
                ok,
                error: ok ? null : errorMessage(error),
                result,
                snapshot,
            });
        };

        // The adds below wait for the songs' details: a whole-queue write during that wait is not undone.
        const queueWritesAtStart = wholeQueueWritesSoFar();
        try {
            if (activePlaybackContext !== 'main' || isNowPlayingStageActive) {
                throw new Error('Queue editing is not supported in the current playback context.');
            }

            const baseQueue = playQueue.length > 0 ? [...playQueue] : (currentSong ? [currentSong] : []);
            let nextQueue = baseQueue;
            let actionData: StageQueueMutationSummary | undefined;
            let diffDraft: StagePlayerQueueDiffDraft;

            switch (request.action) {
                case 'append':
                case 'insert-next': {
                    const songs = await loadStageQueueSongs(request);
                    // Its diff is reckoned against `baseQueue`, so it fails rather than add to the queue of now.
                    if (wholeQueueWritesSoFar() !== queueWritesAtStart) {
                        throw new Error('The queue changed while the request was loading.');
                    }
                    const { nextQueue: newQueue, affectedSongs, changed } = applyQueueAddBehavior({
                        queue: baseQueue,
                        songs,
                        currentSong,
                        behavior: request.action === 'append' ? 'append' : 'next',
                    });
                    nextQueue = newQueue;
                    actionData = {
                        changed,
                        affectedCount: affectedSongs.length,
                        deduplicated: nextQueue.length - baseQueue.length < songs.length,
                    };
                    const nextSnapshot = buildStageQueueOperationSnapshot(currentSong, nextQueue);
                    diffDraft = buildStageQueueAddDiffDraft(request.action, baseQueue, nextQueue, affectedSongs, nextSnapshot);
                    break;
                }
                case 'remove': {
                    const removeIndex = resolveStageQueueIndex(baseQueue, request);
                    if (removeIndex < 0) {
                        throw new Error('Queue item was not found.');
                    }
                    const targetSong = baseQueue.at(removeIndex);
                    if (
                        currentSong
                        && targetSong
                        && getPlaybackSongKey(targetSong) === getPlaybackSongKey(currentSong)
                    ) {
                        throw new Error('Removing the current track is not supported.');
                    }
                    nextQueue = baseQueue.filter((_, index) => index !== removeIndex);
                    diffDraft = { ops: [{ op: 'remove', index: removeIndex }] };
                    break;
                }
                case 'move': {
                    const fromIndex = resolveStageQueueIndex(baseQueue, request);
                    const toIndex = typeof request.toIndex === 'number' && Number.isInteger(request.toIndex)
                        ? request.toIndex
                        : -1;
                    if (fromIndex < 0 || toIndex < 0 || toIndex >= baseQueue.length) {
                        throw new Error('Queue move requires valid from and to indexes.');
                    }
                    if (!baseQueue.at(fromIndex)) {
                        throw new Error('Queue item was not found.');
                    }
                    nextQueue = moveQueueItem(baseQueue, fromIndex, toIndex);
                    diffDraft = fromIndex === toIndex ? { ops: [] } : { ops: [{ op: 'move', from: fromIndex, to: toIndex }] };
                    break;
                }
                case 'select': {
                    const selectIndex = resolveStageQueueIndex(baseQueue, request);
                    if (selectIndex < 0) {
                        throw new Error('Queue select requires a valid queueItemId or index.');
                    }
                    const selectedSong = baseQueue.at(selectIndex);
                    if (!selectedSong) {
                        throw new Error('Queue item was not found.');
                    }
                    await playSong(selectedSong, baseQueue, isFmMode, { shouldNavigateToPlayer: true });
                    await complete(
                        true,
                        null,
                        { diff: { ops: [{ op: 'select', index: selectIndex }] } },
                        buildStageQueueOperationSnapshot(selectedSong, baseQueue),
                    );
                    return;
                }
                case 'clear': {
                    nextQueue = currentSong ? [currentSong] : [];
                    diffDraft = currentSong ? buildReloadQueueDiffDraft() : { ops: [{ op: 'clear' }] };
                    break;
                }
                default: {
                    const unexpectedAction: never = request.action;
                    throw new Error(`Unsupported queue action: ${String(unexpectedAction)}`);
                }
            }

            if (wholeQueueWritesSoFar() !== queueWritesAtStart) {
                throw new Error('The queue changed while the request was loading.');
            }
            setPlayQueue(nextQueue);
            void persistLastPlaybackCache(currentSong, nextQueue);
            // An edit in place on the stage (move / remove), as one in the app (createQueueMutations): where
            // the songs around the one playing changed, they are fetched ahead again.
            if (request.action === 'move' || request.action === 'remove') {
                refreshPrefetchAfterQueueEdit(currentSong, baseQueue, nextQueue, audioQuality, userId);
            }
            await complete(
                true,
                null,
                {
                    ...actionData,
                    diff: diffDraft,
                },
                buildStageQueueOperationSnapshot(currentSong, nextQueue),
            );
        } catch (error) {
            console.warn('[Stage] Failed to handle player queue request', error);
            await complete(false, error);
        }
    }, [
        activePlaybackContext,
        audioQuality,
        buildStageQueueOperationSnapshot,
        currentSong,
        isFmMode,
        isNowPlayingStageActive,
        loadStageQueueSongs,
        persistLastPlaybackCache,
        playQueue,
        playSong,
        userId,
    ]);

    useEffect(() => {
        const electronBridge = getElectronBridge();
        if (!electronBridge) {
            return;
        }

        return electronBridge.onStagePlayerQueueRequest((request) => {
            void handleStagePlayerQueueRequest(request);
        });
    }, [handleStagePlayerQueueRequest]);

    return {
        handleStageExternalPlayRequest,
    };
}
