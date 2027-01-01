import { getExternalAudioSong } from '../../../../services/externalAudioRegistry';
import { isExternalRoute, yieldExternalPlayback } from '../../../../services/onlineMusic/externalPlayback';
import type { OnlineFailure } from '../../../../services/onlineMusic/failure/onlineFailureCase';
import { omni } from '../../../../services/onlineMusic/omni';
import { hifiTransport, isHifiRoute } from '../../../../services/hifi/hifiPlayback';
import type { TransportIntentMark } from '../../../../services/playbackFade';
import { useAudioSettingsStore } from '../../../../stores/useAudioSettingsStore';
import { setStatusMessage as setStatusMsg } from '../../../../stores/useStatusMessageStore';
import type { LocalSong, SongResult, StatusMessage, UnifiedSong } from '../../../../types';
import type { PlaybackNavigationOptions } from '../../../../types/appPlayback';
import type { NavidromeSong } from '../../../../types/navidrome';
import {
    getPlaybackSongKey,
    resolveNavidromePlaybackCarrier,
    samePlaybackKeySequence,
} from '../../../../utils/appPlaybackGuards';
import { openLoginWindow } from '../../../login/loginWindowStore';

// Pure constants and stateless helpers shared across single-track playback orchestration.

export const MAX_UNAVAILABLE_AUTO_SKIP_COUNT = 2;
export const UNAVAILABLE_SKIP_CONFIRM_TIMEOUT_MS = 5000;
export const UNAVAILABLE_SKIP_CONFIRM_INTERVAL_MS = 1000;

// The nonce of a skip prompt's toast: one toast for the whole count, and a new one for the next song's,
// even when it says the same.
let skipPromptCount = 0;

export const nextSkipPromptNonce = (): number => {
    skipPromptCount += 1;
    return skipPromptCount;
};

// 「无法播放时自动跳过」 is read when a failure happens, not subscribed to: whether a failure stops and
// whether its skip is counted are decided by the same reading.
export const readAutoSkipUnplayable = () => useAudioSettingsStore.getState().autoSkipUnplayable;

/** `live` holds the same songs as `landed` in another order (a reorder in place, not a new queue). */
export const isSameSongsReordered = (live: readonly SongResult[], landed: readonly SongResult[]): boolean => {
    if (live === landed || live.length !== landed.length || samePlaybackKeySequence(live, landed)) return false;
    const landedKeys = new Set(landed.map(getPlaybackSongKey));
    return landedKeys.size === live.length && live.every(song => landedKeys.has(getPlaybackSongKey(song)));
};

// The cases where the address may come at once if asked again after a while: a lookup of another
// version that failed this way is told as that, not as the song being taken down.
export const isPassingFailure = (shown: OnlineFailure) => (
    shown.case === 'unreachable' || shown.case === 'retry-later' || shown.case === 'local-service-stopped'
);

// The stops that leave the current song where it is pause what actually sounds it. On the HiFi route that
// is mpv: the deck there has no source, so pausing it alone left the song playing under a stopped player.
// The external player is the same case one step further out.
export const pauseWhatIsSounding = (audio: HTMLAudioElement | null) => {
    audio?.pause();
    if (isHifiRoute()) void hifiTransport.pause();
    // The external player gives the song up completely: pressing play again starts it through the
    // play path (which replays a queue that ended), not by resuming a player left at the end.
    if (isExternalRoute()) yieldExternalPlayback('the song stops');
};

// A sign-in that has run out comes with the button that opens the sign-in window for that platform.
// An account the platform will not play for, where the platform has a setup checklist (another way to
// play, for one), comes with the button that opens that checklist; so does a source not set up yet.
export const withSignInAction = (
    shown: OnlineFailure,
    said: StatusMessage,
    t: (key: string) => string,
): StatusMessage => {
    const signInTo = shown.case === 'sign-in-needed' ? shown.providerId : undefined;
    if (signInTo) {
        return {
            ...said,
            actionLabel: t('failure.signIn'),
            onAction: () => {
                setStatusMsg(null);
                openLoginWindow(signInTo);
            },
        };
    }
    const setUp = (shown.case === 'account-refused' || shown.case === 'not-configured') && shown.providerId && omni.hasSetup(shown.providerId) ? shown.providerId : undefined;
    return setUp ? {
        ...said,
        actionLabel: t('failure.openSetup'),
        onAction: () => {
            setStatusMsg(null);
            openLoginWindow(setUp, null, 'setup');
        },
    } : said;
};

/**
 * What the caller knows of a failure of the song that is playing: the song and which start of it
 * failed (its key and `startOfAskedSong`, read before the first wait: a failure of a song or a start
 * that no longer plays is dropped), and the retry it has for it (asking for the same address again
 * where it played, instead of playing the song from its start).
 */
export type PlaybackFailureSkipOptions = {
    failedSongKey?: string;
    failedStart?: number;
    retry?: () => void;
    failedAtMs?: number;
    originatedFromMediaNetworkError?: boolean;
    transportIntent?: TransportIntentMark;
    resumeTimeSec?: number;
};

// Keeps unavailable provider entries in the queue so they can be retried after configuration changes.
// Returns the array directly without cloning so unchanged queue references stay stable for memoized views.
export const getPlayableOnlineQueue = (queue: SongResult[]): SongResult[] => queue;

export const buildDeferredPlayOptions = (options: PlaybackNavigationOptions): PlaybackNavigationOptions => ({
    ...options,
    manualQueueStep: false,
    isAutomixAdvance: undefined,
    queueRewritten: undefined,
    startAtSec: undefined,
    autoplay: undefined,
    quietLoadedToast: undefined,
});

export const buildStartOptions = (
    options: PlaybackNavigationOptions,
): Pick<PlaybackNavigationOptions, 'startAtSec' | 'autoplay' | 'quietLoadedToast'> => ({
    startAtSec: options.startAtSec,
    autoplay: options.autoplay,
    quietLoadedToast: options.quietLoadedToast,
});

/** True when a play request originates from an explicit user action rather than an automatic queue/retry step. */
export const isExplicitPlaybackStart = (options: PlaybackNavigationOptions): boolean => (
    options.manualQueueStep === true
    || (
        options.manualQueueStep !== false
        && !options.isAutomixAdvance
        && options.unavailableSkipCount === undefined
    )
);

export const buildLocalDelegatedQueue = (queueContext: SongResult[], localSongs: LocalSong[]): LocalSong[] => {
    if (queueContext.length === 0) return [];
    let localSongsById: Map<string, LocalSong> | null = null;
    const delegatedQueue: LocalSong[] = [];

    for (const queuedSong of queueContext) {
        const songId = (queuedSong as UnifiedSong).localRef?.songId;
        if (!songId) continue;
        if (localSongsById === null && localSongs.length > 0) {
            localSongsById = new Map();
            for (const localSong of localSongs) {
                const { id } = localSong;
                if (!localSongsById.has(id)) {
                    localSongsById.set(id, localSong);
                }
            }
        }
        const matchedSong = localSongsById?.get(songId) ?? getExternalAudioSong(songId);
        if (matchedSong) {
            delegatedQueue.push(matchedSong);
        }
    }

    return delegatedQueue;
};

export const buildNavidromeDelegatedQueue = (queueContext: SongResult[]): NavidromeSong[] => (
    queueContext
        .map(queuedSong => resolveNavidromePlaybackCarrier(queuedSong))
        .filter((queuedSong): queuedSong is NavidromeSong => Boolean(queuedSong))
);
