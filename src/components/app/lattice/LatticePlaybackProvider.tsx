import { createContext, lazy, Suspense, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { MotionValue } from 'framer-motion';
import type { LyricData, SongResult } from '../../../types';
import type { CommandPalettePlaybackContext } from '../../command-palette/types';
import type { PlayerControlSlotContext } from '../../floating-player/playerControlSlotActions';
import { canDislikeCurrentSong, resolveLikeAvailability } from '../../../utils/playerLikeAvailability';
import { canShuffleQueue, resolvePlaybackNeighbors } from '../../../utils/playbackNeighbors';
import { isQueueSongPlayable } from '../playback/playableSong';
import { resolveLyricSeekMediaTime } from '../../../utils/lyrics/lyricSeekTime';

// src/components/app/lattice/LatticePlaybackProvider.tsx
// Reuses the main bar's playback actions and keeps its timeline outside transformed cards.
const LyricsTimelineModal = lazy(() => import('../../modal/LyricsTimelineModal'));
export type LatticePlaybackActions = {
    playback: Pick<CommandPalettePlaybackContext, 'prev' | 'next' | 'toggleLoop' | 'shuffleQueue' | 'toggleSongLike' | 'isSongLiked' | 'isFmMode'>;
    loopMode: PlayerControlSlotContext['loopMode'];
    invokeCommandById: PlayerControlSlotContext['invokeCommandById'];
    canInvokeCommandById: PlayerControlSlotContext['canInvokeCommandById'];
    /** 私人 FM 的「不喜欢」：记下不喜欢并切到下一首（与播放页电台面板的垃圾桶同一个动作）。 */
    fmDislike: () => void;
    isStageActive?: boolean;
    disabled?: boolean;
};
/** 主播放条槽位的上下文，加上电台墙要的「不喜欢」。 */
export type LatticePlaybackContext = PlayerControlSlotContext & {
    isFmMode: boolean;
    onDislike: () => void;
    canDislike: boolean;
};
const PlaybackContext = createContext<LatticePlaybackContext | null>(null);
export const useLatticePlaybackActions = () => {
    const context = useContext(PlaybackContext);
    if (!context) throw new Error('Lattice playback controls need their provider');
    return context;
};

type Props = {
    actions: LatticePlaybackActions;
    currentSong: SongResult | null;
    queue: SongResult[];
    lyrics: LyricData | null;
    currentTime: MotionValue<number>;
    /** The lyric clock (media time + preview clip start - manual offset): what the timeline's lines are timed on. */
    lyricCurrentTime: MotionValue<number>;
    duration: number;
    /** Seeks the media, in media time. */
    onSeek: (time: number) => void;
    isDaylight: boolean;
    children: ReactNode;
};

export default function LatticePlaybackProvider({ actions, currentSong, queue, lyrics, currentTime, lyricCurrentTime, duration, onSeek, isDaylight, children }: Props) {
    const [timelineOpen, setTimelineOpen] = useState(false);
    // Keep inline callbacks from App.tsx behind refs so unrelated App renders do not invalidate
    // the playback context consumed by LatticePlaybackControls and LatticeExtraControls.
    const fmDislikeRef = useRef(actions.fmDislike);
    fmDislikeRef.current = actions.fmDislike;
    const toggleSongLikeRef = useRef(actions.playback.toggleSongLike);
    toggleSongLikeRef.current = actions.playback.toggleSongLike;
    const onDislike = useCallback(() => { fmDislikeRef.current(); }, []);
    const onLike = useCallback(() => { void toggleSongLikeRef.current(); }, []);
    const onToggleTimeline = useCallback(() => setTimelineOpen(value => !value), []);

    // The timeline highlights and seeks on the lyric clock; a click is turned back into media time
    // here (see resolveLyricSeekMediaTime for a line outside a preview clip).
    const seekLyricTime = (lyricTimeSec: number) => {
        const target = resolveLyricSeekMediaTime(lyricTimeSec, {
            mediaTimeSec: currentTime.get(), lyricTimeSec: lyricCurrentTime.get(), durationSec: duration,
        });
        if (target !== null) onSeek(target);
    };
    const {
        loopMode,
        invokeCommandById,
        canInvokeCommandById,
        isStageActive,
        disabled,
        playback: {
            prev,
            next,
            toggleLoop,
            shuffleQueue,
            isSongLiked,
            isFmMode,
        },
    } = actions;
    const hasLyrics = Boolean(lyrics?.lines.length);
    const context = useMemo<LatticePlaybackContext>(() => {
        const neighbors = resolvePlaybackNeighbors({
            playQueue: queue,
            currentSong,
            loopMode,
            isFmMode,
            isStageActive: Boolean(isStageActive),
            isPlayable: isQueueSongPlayable,
        });
        return {
            loopMode,
            onToggleLoop: toggleLoop,
            onPrev: prev,
            onNext: next,
            canPrev: neighbors.prev.canGo && !disabled,
            canNext: neighbors.next.canGo && !disabled,
            onShuffle: shuffleQueue,
            canShuffle: canShuffleQueue(queue.length, isFmMode, Boolean(isStageActive)),
            onLike,
            isLiked: isSongLiked,
            likeDisabled: resolveLikeAvailability(currentSong, Boolean(disabled), Boolean(isStageActive)).disabled,
            hasLyrics,
            onToggleTimeline,
            invokeCommandById,
            canInvokeCommandById,
            isFmMode,
            onDislike,
            canDislike: isFmMode && !disabled && !isStageActive && canDislikeCurrentSong(currentSong),
        };
    }, [
        canInvokeCommandById,
        currentSong,
        disabled,
        hasLyrics,
        invokeCommandById,
        isFmMode,
        isSongLiked,
        isStageActive,
        loopMode,
        next,
        onDislike,
        onLike,
        onToggleTimeline,
        prev,
        queue,
        shuffleQueue,
        toggleLoop,
    ]);
    return <PlaybackContext.Provider value={context}>
        {children}
        {timelineOpen && createPortal(<Suspense fallback={null}>
            <LyricsTimelineModal isOpen onClose={() => setTimelineOpen(false)} lyrics={lyrics}
                currentTime={lyricCurrentTime} duration={duration} onSeek={seekLyricTime} isDaylight={isDaylight} disabled={actions.disabled} />
        </Suspense>, document.body)}
    </PlaybackContext.Provider>;
}
