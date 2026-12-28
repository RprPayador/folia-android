import { wholeQueueWritesSoFar } from '../../../../services/wholeQueueWrites';
import { setPlayerState, startLoadingToPlay, usePlaybackStore } from '../../../../stores/usePlaybackStore';
import { PlayerState } from '../../../../types';
import type { SongResult } from '../../../../types';
import type { PlaybackNavigationOptions } from '../../../../types/appPlayback';
import { replacePlaybackSongWhereQueued } from '../../../../utils/appPlaybackGuards';
import { keepSongsOfProvidersStanding } from '../currentSong';

// src/components/app/playback/start/libraryPlaybackStartHelpers.ts

/*
 * Whether a library play's landing leaves a whole-queue write standing (a mod's replaceQueue, its undo,
 * made while the play waited). playSong hands its own judgement in (`queueRewritten`); a play called here
 * directly with a unified queue (a reload of the song after its lyrics changed, which passes the store's
 * queue) counts the writes from its start; one without (a click in the local library) is a list of its own.
 */
export const queueRewrittenFor = (options: PlaybackNavigationOptions): (() => boolean) => {
    if (options.queueRewritten) return options.queueRewritten;
    const writesAtEntry = wholeQueueWritesSoFar();
    return () => options.unifiedQueue !== undefined && wholeQueueWritesSoFar() !== writesAtEntry;
};

/*
 * How a library play starts. Every play starts its song at the beginning and plays it, with its own
 * 'loading' / 'loaded' toasts; the HiFi bridge, when it moves the song it was playing to the other
 * engine, asks for the place it was at (`startAtSec`), the paused state it was in (`autoplay`) and for
 * the toast that says why to stay (`quietLoadedToast`).
 */
export const playStartOf = (options: PlaybackNavigationOptions) => ({
    startAtSec: typeof options.startAtSec === 'number' && Number.isFinite(options.startAtSec) && options.startAtSec > 0
        ? options.startAtSec
        : 0,
    autoplay: options.autoplay ?? true,
    quiet: options.quietLoadedToast === true,
});

// A play that is to play waits for its song to start; one asked to stay paused is paused at once.
export const settlePlayerStateForStart = (autoplay: boolean) => {
    if (autoplay) startLoadingToPlay();
    else setPlayerState(PlayerState.PAUSED);
};

/*
 * The queue a library play lands in. Rewritten meanwhile: the store's queue as it is now, with the song
 * swapped in only where it holds it (`write` null: nothing to write). Otherwise the play's own, without
 * the songs of a platform signed out of since the play started (`providerDropsAtStart`).
 */
export const landingQueue = (
    rewritten: boolean,
    givenQueue: SongResult[],
    song: SongResult,
    providerDropsAtStart: number,
): { write: SongResult[] | null; queue: SongResult[] } => {
    const own = keepSongsOfProvidersStanding(givenQueue, providerDropsAtStart);
    if (!rewritten) return { write: own, queue: own };
    const live = usePlaybackStore.getState().playQueue;
    const swapped = replacePlaybackSongWhereQueued(live, song);
    return { write: swapped, queue: swapped ?? live };
};
