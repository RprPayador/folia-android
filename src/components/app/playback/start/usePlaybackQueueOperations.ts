import { useCallback } from 'react';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { isSongUnavailable } from '../../../../services/onlineMusic/songAvailability';
import { invalidateAndRefetch } from '../../../../services/prefetchService';
import { useAudioSettingsStore } from '../../../../stores/useAudioSettingsStore';
import { setPlayQueue, usePlaybackStore } from '../../../../stores/usePlaybackStore';
import { setStatusMessage as setStatusMsg } from '../../../../stores/useStatusMessageStore';
import { PlayerState, type QueueAddBehavior, type SongResult } from '../../../../types';
import type { PlaybackNavigationOptions, PlaybackSnapshot } from '../../../../types/appPlayback';
import type { MediaId } from '../../../../types/onlineMusic';
import {
    getPlaybackSongKey,
    isLocalPlaybackSong,
    isNavidromePlaybackSong,
} from '../../../../utils/appPlaybackGuards';
import { canShuffleQueue } from '../../../../utils/playbackNeighbors';
import { applyQueueAddBehavior, queueForPlayingNow } from '../../../../utils/queueAddBehavior';
import { shuffledCopy } from '../../../../utils/shuffledCopy';
import { isQueueSongPlayable } from '../playableSong';
import { shuffleQueueInRounds, useShuffleRoundTracking } from '../shuffle/useShuffleRoundTracking';
import { getPlayableOnlineQueue } from './singleTrackPlaybackHelpers';

// Queue construction and mutation operations for the main playback queue controller.

export type AppendOnlineSongsResult = {
    changed: boolean;
    deduplicated: boolean;
    affectedCount: number;
    currentSong?: SongResult | null;
    baseQueue: SongResult[];
    queue?: SongResult[];
    affectedSongs: SongResult[];
    addBehavior: QueueAddBehavior;
};

/** Builds a queue with `originalSong` replaced by `replacementSong` while filtering other unavailable online items. */
export const buildQueueWithReplacementSong = (
    queue: SongResult[],
    originalSong: SongResult,
    replacementSong: SongResult,
): SongResult[] => {
    const normalizedQueue = queue.length > 0 ? queue : [originalSong];
    const replacedQueue = normalizedQueue.flatMap((queuedSong) => {
        if (isLocalPlaybackSong(queuedSong) || isNavidromePlaybackSong(queuedSong)) {
            return [queuedSong];
        }

        if (getPlaybackSongKey(queuedSong) === getPlaybackSongKey(originalSong)) {
            return [replacementSong];
        }

        if (isSongUnavailable(queuedSong)) {
            return [];
        }

        return [queuedSong];
    });

    if (replacedQueue.length === 0) {
        return [replacementSong];
    }

    if (!replacedQueue.some(queuedSong => (
        getPlaybackSongKey(queuedSong) === getPlaybackSongKey(replacementSong)
    ))) {
        replacedQueue.push(replacementSong);
    }

    return replacedQueue;
};

export type UsePlaybackQueueOperationsParams = {
    isNowPlayingStageActive: boolean;
    userId?: MediaId;
    persistLastPlaybackCache: (song: SongResult | null, queue: SongResult[]) => Promise<void>;
    mainPlaybackSnapshotRef: RefObject<PlaybackSnapshot | null>;
    playSong: (
        requestedSong: SongResult,
        queue?: SongResult[],
        isFmCall?: boolean,
        options?: PlaybackNavigationOptions,
    ) => Promise<void>;
};

export function usePlaybackQueueOperations({
    isNowPlayingStageActive,
    userId,
    persistLastPlaybackCache,
    mainPlaybackSnapshotRef,
    playSong,
}: UsePlaybackQueueOperationsParams) {
    const { t } = useTranslation();
    const audioQuality = useAudioSettingsStore(state => state.audioQuality);
    const currentSong = usePlaybackStore(state => state.currentSong);
    const playQueue = usePlaybackStore(state => state.playQueue);
    const isFmMode = usePlaybackStore(state => state.isFmMode);

    const appendOnlineSongsToMainQueue = useCallback((
        songs: SongResult[],
        options?: { suppressToast?: boolean },
    ): AppendOnlineSongsResult => {
        // The queue, the song and the add setting as the stores hold them now, not as this render saw
        // them: adds made one after another before the next render (a mod's enqueue in a loop, an add
        // after an await) each add to what the one before left, instead of all starting from the same
        // queue and the last one winning.
        const live = usePlaybackStore.getState();
        const addBehavior = useAudioSettingsStore.getState().queueAddBehavior;
        const context = live.activePlaybackContext;
        if (songs.length === 0) {
            return { changed: false, deduplicated: false, affectedCount: 0, baseQueue: [], affectedSongs: [], addBehavior };
        }

        const mainSnapshot = context === 'stage' ? mainPlaybackSnapshotRef.current : null;
        const queueAnchorSong = mainSnapshot?.currentSong ?? (context === 'main' ? live.currentSong : null);
        const existingQueue = mainSnapshot?.playQueue ?? (context === 'main' ? live.playQueue : []);
        const baseQueue = existingQueue.length > 0 ? existingQueue : (queueAnchorSong ? [queueAnchorSong] : []);
        const queueableSongs = songs.filter(song => !isSongUnavailable(song));
        const { nextQueue, affectedSongs, changed } = applyQueueAddBehavior({
            queue: baseQueue,
            songs: queueableSongs,
            currentSong: queueAnchorSong,
            behavior: addBehavior,
        });

        if (context === 'stage') {
            mainPlaybackSnapshotRef.current = mainSnapshot
                ? { ...mainSnapshot, playQueue: nextQueue }
                : {
                    currentSong: queueAnchorSong,
                    lyrics: null,
                    cachedCoverUrl: null,
                    audioSrc: null,
                    playQueue: nextQueue,
                    isFmMode: false,
                    playerState: PlayerState.IDLE,
                    currentTime: 0,
                    duration: 0,
                    currentLineIndex: -1,
                };
        } else {
            setPlayQueue(nextQueue);
        }

        if (changed && affectedSongs.length > 0) {
            void persistLastPlaybackCache(queueAnchorSong, nextQueue);
        }

        if (changed && affectedSongs.length > 0 && !options?.suppressToast) {
            if (addBehavior === 'next') {
                setStatusMsg({ type: 'success', text: t('status.added_to_next_play'), nonce: Date.now(), durationMs: 1200 });
            } else {
                setStatusMsg({ type: 'success', text: t('status.added_to_play_queue'), nonce: Date.now(), durationMs: 1200 });
            }
        }

        return {
            changed,
            deduplicated: nextQueue.length - baseQueue.length < queueableSongs.length,
            affectedCount: affectedSongs.length,
            currentSong: queueAnchorSong,
            baseQueue,
            queue: nextQueue,
            affectedSongs,
            addBehavior,
        };
    }, [mainPlaybackSnapshotRef, persistLastPlaybackCache, t]);

    const addOnlineSongToQueue = useCallback((song: SongResult) => {
        if (isSongUnavailable(song)) {
            return;
        }

        appendOnlineSongsToMainQueue([song]);
    }, [appendOnlineSongsToMainQueue]);

    // Batch variant; returns how many songs the queue actually took so callers that want their own toast can count.
    const addOnlineSongsToQueue = useCallback((songs: SongResult[], options?: { suppressToast?: boolean }) => {
        return appendOnlineSongsToMainQueue(songs, options).affectedCount;
    }, [appendOnlineSongsToMainQueue]);

    const playOnlineQueueFromStart = useCallback((songs: SongResult[]) => {
        const retainedSongs = getPlayableOnlineQueue(songs);
        const firstPlayableSong = retainedSongs.find(isQueueSongPlayable);
        if (!firstPlayableSong) {
            setStatusMsg({ type: 'error', text: t('status.noPlayableSongs') });
            return;
        }

        void playSong(firstPlayableSong, retainedSongs, false);
    }, [playSong, t]);

    // 随机播放（合集、歌手热门的「随机播放」）：整批打乱后再从头播，第一首也是随机的。「一轮不重复」开着时按轮洗
    // （同一批歌接着上一轮，没听过的在前），并记下这一轮。
    const playOnlineQueueShuffled = useCallback((songs: SongResult[]) => {
        const retainedSongs = getPlayableOnlineQueue(songs);
        const shuffledSongs = useAudioSettingsStore.getState().shuffleRoundNoRepeat
            ? shuffleQueueInRounds(retainedSongs, null)
            : shuffledCopy(retainedSongs);
        playOnlineQueueFromStart(shuffledSongs);
    }, [playOnlineQueueFromStart]);

    // 「插进队列播放」（速记簿的行、搜索结果的播放）：已在队列里的直接播，位置不动；不在的照设置里「加入播放队列」
    // 的位置（下一首 / 末尾）放进去再播，和别的加入队列的入口一致。
    const handleQueueAddAndPlay = useCallback((song: SongResult) => {
        const nextQueue = queueForPlayingNow({
            queue: playQueue,
            song,
            currentSong: usePlaybackStore.getState().currentSong,
            behavior: useAudioSettingsStore.getState().queueAddBehavior,
        });
        void playSong(song, nextQueue, false);
    }, [playQueue, playSong]);

    const shuffleQueue = useCallback(() => {
        if (!canShuffleQueue(playQueue.length, isFmMode, isNowPlayingStageActive)) return;

        // 「一轮不重复」：这一轮听过的排到后面（shuffle/useShuffleRoundTracking）。关着时走下面原来的洗法。
        if (useAudioSettingsStore.getState().shuffleRoundNoRepeat) {
            const roundQueue = shuffleQueueInRounds(playQueue, currentSong);
            setPlayQueue(roundQueue);
            // 记进上次播放：重启后接着的是这一轮洗出来的顺序（记着的那一轮只认这个顺序）。
            void persistLastPlaybackCache(currentSong, roundQueue);
            setStatusMsg({ type: 'success', text: t('status.queueShuffled') || 'Queue Shuffled' });
            if (currentSong && roundQueue.length > 1) {
                void invalidateAndRefetch(currentSong, roundQueue, audioQuality, userId);
            }
            return;
        }

        const currentSongKey = currentSong ? getPlaybackSongKey(currentSong) : null;
        let songsToShuffle: SongResult[];
        let firstSong: SongResult | null = null;

        if (currentSongKey) {
            firstSong = playQueue.find(song => getPlaybackSongKey(song) === currentSongKey) || null;
            songsToShuffle = playQueue.filter(song => getPlaybackSongKey(song) !== currentSongKey);
        } else {
            songsToShuffle = [...playQueue];
        }

        for (let index = songsToShuffle.length - 1; index > 0; index -= 1) {
            const randomIndex = Math.floor(Math.random() * (index + 1));
            [songsToShuffle[index], songsToShuffle[randomIndex]] = [songsToShuffle[randomIndex], songsToShuffle[index]];
        }

        const nextQueue = firstSong ? [firstSong, ...songsToShuffle] : songsToShuffle;

        setPlayQueue(nextQueue);
        void persistLastPlaybackCache(currentSong, nextQueue);
        setStatusMsg({ type: 'success', text: t('status.queueShuffled') || 'Queue Shuffled' });

        if (currentSong && nextQueue.length > 1) {
            void invalidateAndRefetch(currentSong, nextQueue, audioQuality, userId);
        }
    }, [audioQuality, currentSong, isFmMode, isNowPlayingStageActive, persistLastPlaybackCache, playQueue, t, userId]);

    // 「一轮不重复」：切歌时记下这一轮听过的；列表循环下整轮听完静默重洗（不弹提示，正在播的这首钉在最前），
    // 下一首按新队列重新预取。
    useShuffleRoundTracking({
        currentSong,
        playQueue,
        isFmMode,
        isStageActive: isNowPlayingStageActive,
        reshuffle: (nextQueue, playing) => {
            setPlayQueue(nextQueue);
            // 记进上次播放：重启后恢复的是这一轮的顺序，否则恢复出旧顺序，这一轮就再也认不出来。
            void persistLastPlaybackCache(playing, nextQueue);
            void invalidateAndRefetch(playing, nextQueue, audioQuality, userId);
        },
    });

    const clearQueue = useCallback(() => {
        if (isNowPlayingStageActive) return;
        if (playQueue.length === 0) return;

        setPlayQueue([]);
        void persistLastPlaybackCache(currentSong, []);
        setStatusMsg({ type: 'success', text: t('status.queueCleared') || 'Queue cleared', nonce: Date.now(), durationMs: 1200 });
    }, [currentSong, isNowPlayingStageActive, persistLastPlaybackCache, playQueue, t]);

    return {
        appendOnlineSongsToMainQueue,
        addOnlineSongToQueue,
        addOnlineSongsToQueue,
        playOnlineQueueFromStart,
        playOnlineQueueShuffled,
        handleQueueAddAndPlay,
        shuffleQueue,
        clearQueue,
    };
}
