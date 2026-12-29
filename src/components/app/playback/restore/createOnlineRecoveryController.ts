import type { MutableRefObject, RefObject } from 'react';
import { applyOnlineAudioSourceMetadata } from '../../../../services/onlinePlayback';
import type { SongResult } from '../../../../types';
import type { AudioQualityPreference } from '../../../../types/onlineMusic';
import {
    getOnlineProviderIdForSong,
    getPlaybackSongKey,
    isLocalPlaybackSong,
    isNavidromePlaybackSong,
    isSamePlaybackSong,
    isStagePlaybackSong,
    replacePlaybackSongWhereQueued,
} from '../../../../utils/appPlaybackGuards';
import { reloadAudioSrc, setCurrentSong, setPlayQueue, usePlaybackStore } from '../../../../stores/usePlaybackStore';
import { askedSongKeyRef, startOfAskedSong } from '../currentSong';
import { loadOnlineSongAudio } from '../source/songAudioSource';
import { onlineFailureOf, type OnlineFailure } from '../../../../services/onlineMusic/failure/onlineFailureCase';
import { isNetworkDefinitelyOffline } from '../../../../services/androidNetworkState';

// src/components/app/playback/restore/createOnlineRecoveryController.ts

// What asking for the song's address again came to. `failure` is there where the address was asked
// for and could not be had: it says why, where the media error alone would not. `stale`: the song
// changed, or started again, while its address was asked for: nothing is to be done with the answer.
export type OnlineRecovery = { recovered: true } | { recovered: false; stale?: true; failure?: OnlineFailure };

export interface OnlineRecoveryOptions {
    failedSrc?: string | null;
    resumeAt?: number;
    autoplay: boolean;
    // Asked again when the address has come: a pause pressed while it was asked for stands.
    shouldAutoplay?: () => boolean;
    // A retry the listener asked for: the same file may be asked for once more.
    force?: boolean;
    // The media cache's copy is the one that failed to play: the platform is asked, not the cache.
    bypassMediaCache?: boolean;
}

type RecoveryControllerParams = {
    audioQuality: AudioQualityPreference;
    currentSong: SongResult | null;
    audioSrc: string | null;
    audioRef: RefObject<HTMLAudioElement | null>;
    blobUrlRef: MutableRefObject<string | null>;
    shouldAutoPlayRef: MutableRefObject<boolean>;
    pendingResumeTimeRef: MutableRefObject<number | null>;
    // The recoveries in flight, one per start of a song (its key and `startOfAskedSong`): one for a
    // start never answers for another, also when the same song was started again.
    onlinePlaybackRecoveryRef: MutableRefObject<Map<string, Promise<OnlineRecovery>>>;
    lastAudioRecoverySourceRef: MutableRefObject<string | null>;
    currentOnlineAudioUrlFetchedAtRef: MutableRefObject<number | null>;
    persistLastPlaybackCache: (song: SongResult | null, queue: SongResult[]) => Promise<void>;
    onlineAudioUrlTtlMs: number;
    onlineAudioUrlRefreshBufferMs: number;
    autoRetryDelaysMs?: readonly number[];
    retrySleep?: (ms: number) => Promise<void>;
};

const DEFAULT_RECOVERY_RETRY_DELAYS_MS: readonly number[] = [800, 1600];
const defaultRetrySleep = (ms: number): Promise<void> => new Promise(resolve => {
    setTimeout(resolve, ms);
});

const PROXY_TARGET_URL_PARAMS = new Set(['url', 'target', 'src']);
const EPHEMERAL_PROXY_QUERY_PARAMS = new Set([
    'once',
    'token',
    'sig',
    'signature',
    'ts',
    'timestamp',
    'expires',
    'exp',
    'vkey',
    'guid',
    'nonce',
    '_t',
]);
const RELATIVE_URL_SENTINEL_BASE = 'http://folia-relative.invalid';
const MAX_RECOVERY_KEY_UNWRAP_DEPTH = 3;

const isLoopbackHostname = (hostname: string): boolean => {
    const normalized = hostname.toLowerCase();
    return normalized === 'localhost'
        || normalized === '127.0.0.1'
        || normalized === '::1'
        || normalized === '[::1]';
};

const isProxyPathname = (pathname: string): boolean => (
    pathname.startsWith('/__folia_')
    || /(?:^|\/)proxy(?:\/|$)/i.test(pathname)
);

const hasProxyTargetUrlParam = (params: URLSearchParams): boolean => {
    for (const [key, value] of params.entries()) {
        if (!PROXY_TARGET_URL_PARAMS.has(key.toLowerCase())) continue;
        if (/^(?:https?|folia-mod):\/\//i.test(value) || value.startsWith('/')) {
            return true;
        }
    }
    return false;
};

const canonicalizeProxySearchParams = (params: URLSearchParams, depth: number): string => {
    const entries: [string, string][] = [];
    for (const [key, value] of params.entries()) {
        const lowerKey = key.toLowerCase();
        if (EPHEMERAL_PROXY_QUERY_PARAMS.has(lowerKey)) {
            continue;
        }
        if (PROXY_TARGET_URL_PARAMS.has(lowerKey) && depth < MAX_RECOVERY_KEY_UNWRAP_DEPTH) {
            const normalizedTarget = normalizeOnlineRecoveryKey(value, depth + 1);
            entries.push([key, normalizedTarget ?? value]);
            continue;
        }
        entries.push([key, value]);
    }
    entries.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
    const canonical = new URLSearchParams();
    for (const [key, value] of entries) {
        canonical.append(key, value);
    }
    return canonical.toString();
};

const normalizeOnlineRecoveryKey = (src: string | null | undefined, depth: number): string | null => {
    if (!src) {
        return null;
    }

    const isRelativePath = src.startsWith('/') && !src.startsWith('//');

    try {
        const parsedUrl = isRelativePath
            ? new URL(src, RELATIVE_URL_SENTINEL_BASE)
            : new URL(src);
        // A source mod's `_media` address that is made anew for every request carries its one-time key in `once`
        // (api.media.serve): the rest of the address names the file.
        if (parsedUrl.protocol === 'folia-mod:' && parsedUrl.searchParams.has('once')) {
            parsedUrl.searchParams.delete('once');
            return parsedUrl.href;
        }
        // Only remote streams carry a token in the query; blob: and friends have no meaningful origin.
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
            return src;
        }

        const isProxyUrl = isRelativePath
            || isLoopbackHostname(parsedUrl.hostname)
            || isProxyPathname(parsedUrl.pathname)
            || hasProxyTargetUrlParam(parsedUrl.searchParams);

        if (isProxyUrl) {
            const canonicalQuery = canonicalizeProxySearchParams(parsedUrl.searchParams, depth);
            const base = isRelativePath ? parsedUrl.pathname : `${parsedUrl.origin}${parsedUrl.pathname}`;
            return canonicalQuery ? `${base}?${canonicalQuery}` : base;
        }

        return `${parsedUrl.origin}${parsedUrl.pathname}`;
    } catch {
        return src;
    }
};

// Provider stream URLs carry a per-request token in the query (QQ mints a fresh `vkey`/`guid`
// every call), so comparing whole URLs never matches and the error -> refresh -> error cycle
// runs unbounded. The origin+path identifies the media file itself, which is what "we already
// refreshed this and it still failed" actually means. Proxy URLs (such as local/same-origin
// `/__folia_source_media?url=...`) preserve canonicalized non-ephemeral query params and
// recursively normalize their wrapped target URL so distinct tracks or ports never collide.
// Cleared again once playback succeeds.
export const getOnlineRecoveryKey = (src: string | null | undefined): string | null => (
    normalizeOnlineRecoveryKey(src, 0)
);

// Preserves an existing positive resume breakpoint when recovery starts from an unloaded or detached element (currentTime === 0).
export const resolveNextPendingResumeTime = (
    existingPending: number | null,
    resumeAt: number | undefined,
    audioCurrentTime: number | undefined,
): number => {
    if (resumeAt !== undefined && Number.isFinite(resumeAt) && resumeAt > 0) {
        return resumeAt;
    }
    if (existingPending !== null && Number.isFinite(existingPending) && existingPending > 0) {
        return existingPending;
    }
    return audioCurrentTime !== undefined && Number.isFinite(audioCurrentTime) && audioCurrentTime > 0
        ? audioCurrentTime
        : 0;
};

// Creates online-stream refresh and recovery helpers without tying them to a React hook.
export const createOnlineRecoveryController = ({
    audioQuality,
    currentSong,
    audioSrc,
    audioRef,
    blobUrlRef,
    shouldAutoPlayRef,
    pendingResumeTimeRef,
    onlinePlaybackRecoveryRef,
    lastAudioRecoverySourceRef,
    currentOnlineAudioUrlFetchedAtRef,
    persistLastPlaybackCache,
    onlineAudioUrlTtlMs,
    onlineAudioUrlRefreshBufferMs,
    autoRetryDelaysMs = DEFAULT_RECOVERY_RETRY_DELAYS_MS,
    retrySleep = defaultRetrySleep,
}: RecoveryControllerParams) => {
    const shouldRefreshCurrentOnlineAudioSource = () => {
        if (!currentSong || isLocalPlaybackSong(currentSong) || isNavidromePlaybackSong(currentSong) || isStagePlaybackSong(currentSong)) {
            return false;
        }

        if (!audioSrc || audioSrc.startsWith('blob:')) {
            return false;
        }

        const fetchedAt = currentOnlineAudioUrlFetchedAtRef.current;
        if (!fetchedAt) {
            return false;
        }

        return Date.now() - fetchedAt >= onlineAudioUrlTtlMs - onlineAudioUrlRefreshBufferMs;
    };

    // Asks for a fresh address for the current online song. What a failure means is the caller's to
    // decide; a failure never touches the queue or the cache.
    const recoverOnlinePlaybackSource = async ({
        failedSrc,
        resumeAt,
        autoplay,
        shouldAutoplay,
        force = false,
        bypassMediaCache = false,
    }: OnlineRecoveryOptions): Promise<OnlineRecovery> => {
        const song = currentSong;
        const audioElement = audioRef.current;

        if (!song || !audioElement || isLocalPlaybackSong(song) || isNavidromePlaybackSong(song) || isStagePlaybackSong(song)) {
            return { recovered: false };
        }

        const songKey = getPlaybackSongKey(song);
        const normalizedFailedSrc = getOnlineRecoveryKey(failedSrc || audioElement.currentSrc || audioSrc || null);
        const failedRecoveryGuardKey = normalizedFailedSrc ? `${songKey}::${normalizedFailedSrc}` : null;
        if (!force && failedRecoveryGuardKey && lastAudioRecoverySourceRef.current === failedRecoveryGuardKey) {
            return { recovered: false };
        }

        const start = startOfAskedSong();
        const recoveryKey = `${songKey}#${start}`;
        const pendingRecovery = onlinePlaybackRecoveryRef.current.get(recoveryKey);
        if (pendingRecovery) {
            return pendingRecovery;
        }

        const recoveryTask = (async (): Promise<OnlineRecovery> => {
            if (failedRecoveryGuardKey) {
                lastAudioRecoverySourceRef.current = failedRecoveryGuardKey;
            }

            try {
                const isStillCurrent = () => (
                    askedSongKeyRef.current === songKey
                    && startOfAskedSong() === start
                    && Boolean(audioRef.current)
                );
                let audioResult = await loadOnlineSongAudio(song, audioQuality, null, { bypassMediaCache });
                for (const delayMs of autoRetryDelaysMs) {
                    if (
                        audioResult.kind !== 'unavailable'
                        || audioResult.failure.case !== 'unreachable'
                        || !isStillCurrent()
                        || isNetworkDefinitelyOffline()
                    ) {
                        break;
                    }
                    await retrySleep(delayMs);
                    if (!isStillCurrent() || isNetworkDefinitelyOffline()) {
                        break;
                    }
                    audioResult = await loadOnlineSongAudio(song, audioQuality, null, { bypassMediaCache });
                }
                if (askedSongKeyRef.current !== songKey || startOfAskedSong() !== start || !audioRef.current) {
                    if (audioResult.kind === 'ok' && audioResult.blobUrl) {
                        URL.revokeObjectURL(audioResult.blobUrl);
                    }
                    return { recovered: false, stale: true };
                }

                if (audioResult.kind === 'unavailable') {
                    return { recovered: false, failure: audioResult.failure };
                }

                if (blobUrlRef.current && blobUrlRef.current !== audioResult.blobUrl) {
                    URL.revokeObjectURL(blobUrlRef.current);
                    blobUrlRef.current = null;
                }

                if (audioResult.blobUrl) {
                    blobUrlRef.current = audioResult.blobUrl;
                }

                const resolvedSong = applyOnlineAudioSourceMetadata(song, audioResult.replayGain);
                const replayGain = resolvedSong.replayGain;
                if (replayGain) {
                    setCurrentSong(prev => {
                        if (!prev || !isSamePlaybackSong(prev, song)) return prev;
                        return { ...prev, replayGain };
                    });
                    // The queue as it is now: a retry can be pressed long after the error, and the
                    // queue's edits made meanwhile stay.
                    // Only the entry is refreshed with its gain: a song the queue no longer holds (the user
                    // removed it, or a mod replaced the queue) is not put back in front of it.
                    const liveQueue = usePlaybackStore.getState().playQueue;
                    const resolvedQueue = replacePlaybackSongWhereQueued(liveQueue, resolvedSong);
                    if (resolvedQueue) setPlayQueue(resolvedQueue);
                    void persistLastPlaybackCache(
                        resolvedSong,
                        resolvedQueue ?? liveQueue,
                    );
                }

                pendingResumeTimeRef.current = resolveNextPendingResumeTime(
                    pendingResumeTimeRef.current,
                    resumeAt,
                    audioRef.current.currentTime,
                );
                // A fresh address must not undo a pause pressed while it was asked for.
                shouldAutoPlayRef.current = autoplay && (shouldAutoplay?.() ?? true);
                currentOnlineAudioUrlFetchedAtRef.current = audioResult.fetchedAt;
                reloadAudioSrc(audioResult.audioSrc);
                return { recovered: true };
            } catch (error) {
                console.error('[App] Failed to recover online playback source', error);
                const providerId = getOnlineProviderIdForSong(song) ?? undefined;
                return { recovered: false, failure: onlineFailureOf({ operation: 'audio', providerId }, { error }) };
            } finally {
                onlinePlaybackRecoveryRef.current.delete(recoveryKey);
            }
        })();

        onlinePlaybackRecoveryRef.current.set(recoveryKey, recoveryTask);
        return recoveryTask;
    };

    return {
        shouldRefreshCurrentOnlineAudioSource,
        recoverOnlinePlaybackSource,
    };
};
