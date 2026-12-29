import type { RefObject } from 'react';
import { getLocalSong } from '../../../../services/db';
import { getExternalAudioSong } from '../../../../services/externalAudioRegistry';
import { getNavidromeConfig } from '../../../../services/navidromeService';
import { reloadAudioSrc } from '../../../../stores/usePlaybackStore';
import type { LocalSong, SongResult } from '../../../../types';
import {
    getPlaybackSongKey,
    isLocalPlaybackSong,
    isNavidromePlaybackSong,
    resolveNavidromePlaybackCarrier,
} from '../../../../utils/appPlaybackGuards';
import { askedSongKeyRef, startOfAskedSong } from '../currentSong';
import { loadLocalSongAudio, loadNavidromeSongAudio } from '../source/songAudioSource';
import { resolveNextPendingResumeTime } from './createOnlineRecoveryController';

// src/components/app/playback/restore/createNonOnlineRecoveryController.ts
// Reloads audio sources for local and Navidrome songs when resuming from a missing or errored deck.

export type NonOnlineRecoveryFailureReason =
    | 'local-not-found'
    | 'local-unreadable'
    | 'local-read-failed'
    | 'navidrome-unconfigured'
    | 'navidrome-invalid-song'
    | 'unsupported'
    | 'unknown';

export type NonOnlineRecovery =
    | { recovered: true }
    | {
        recovered: false;
        stale?: true;
        reason?: NonOnlineRecoveryFailureReason;
        messageKey?: string;
        error?: unknown;
    };

export interface NonOnlineRecoveryOptions {
    song: SongResult;
    resumeAt?: number;
    autoplay: boolean;
    shouldAutoplay?: () => boolean;
}

type NonOnlineRecoveryControllerParams = {
    audioRef: RefObject<HTMLAudioElement | null>;
    blobUrlRef: RefObject<string | null>;
    shouldAutoPlayRef: RefObject<boolean>;
    pendingResumeTimeRef: RefObject<number | null>;
    currentOnlineAudioUrlFetchedAtRef: RefObject<number | null>;
};

// Creates reload helpers for local and Navidrome playback sources without tying them to a React hook.
export const createNonOnlineRecoveryController = ({
    audioRef,
    blobUrlRef,
    shouldAutoPlayRef,
    pendingResumeTimeRef,
    currentOnlineAudioUrlFetchedAtRef,
}: NonOnlineRecoveryControllerParams) => {
    const inFlightRecoveries = new Map<string, Promise<NonOnlineRecovery>>();

    const recoverNonOnlinePlaybackSource = async ({
        song,
        resumeAt,
        autoplay,
        shouldAutoplay,
    }: NonOnlineRecoveryOptions): Promise<NonOnlineRecovery> => {
        if (!audioRef.current) {
            return { recovered: false, reason: 'unsupported' };
        }

        const songKey = getPlaybackSongKey(song);
        const start = startOfAskedSong();
        const recoveryKey = `${songKey}#${start}`;
        const pending = inFlightRecoveries.get(recoveryKey);
        if (pending) {
            return pending;
        }

        const isStillCurrent = () => (
            askedSongKeyRef.current === songKey
            && startOfAskedSong() === start
            && Boolean(audioRef.current)
        );

        const task = (async (): Promise<NonOnlineRecovery> => {
            if (isLocalPlaybackSong(song)) {
                const localSongId = song.localRef.songId;
                if (!localSongId) {
                    return {
                        recovered: false,
                        reason: 'local-not-found',
                        messageKey: 'status.localSongNotInLibrary',
                    };
                }

                let localSong: LocalSong | null | undefined;
                try {
                    localSong = await getLocalSong(localSongId);
                } catch (error) {
                    if (!isStillCurrent()) {
                        return { recovered: false, stale: true };
                    }
                    localSong = getExternalAudioSong(localSongId);
                    if (!localSong) {
                        console.error('[NonOnlineRecovery] Failed to read local song record', error);
                        return {
                            recovered: false,
                            reason: 'local-read-failed',
                            messageKey: 'status.localLibraryReadFailed',
                            error,
                        };
                    }
                }

                if (!isStillCurrent()) {
                    return { recovered: false, stale: true };
                }

                if (!localSong) {
                    localSong = getExternalAudioSong(localSongId);
                }

                if (!localSong) {
                    return {
                        recovered: false,
                        reason: 'local-not-found',
                        messageKey: 'status.localSongNotInLibrary',
                    };
                }

                let loaded;
                try {
                    loaded = await loadLocalSongAudio(localSong);
                } catch (error) {
                    if (!isStillCurrent()) {
                        return { recovered: false, stale: true };
                    }
                    console.error('[NonOnlineRecovery] Failed to load local song audio', error);
                    return {
                        recovered: false,
                        reason: 'local-unreadable',
                        messageKey: 'status.localFilePlaybackError',
                        error,
                    };
                }

                if (!isStillCurrent()) {
                    if (loaded?.blobUrl) {
                        URL.revokeObjectURL(loaded.blobUrl);
                    }
                    return { recovered: false, stale: true };
                }

                if (!loaded) {
                    return {
                        recovered: false,
                        reason: 'local-unreadable',
                        messageKey: 'status.localFileReauthorize',
                    };
                }

                if (blobUrlRef.current && blobUrlRef.current !== loaded.blobUrl) {
                    URL.revokeObjectURL(blobUrlRef.current);
                    blobUrlRef.current = null;
                }
                blobUrlRef.current = loaded.blobUrl;

                pendingResumeTimeRef.current = resolveNextPendingResumeTime(
                    pendingResumeTimeRef.current,
                    resumeAt,
                    audioRef.current?.currentTime,
                );
                shouldAutoPlayRef.current = autoplay && (shouldAutoplay?.() ?? true);
                currentOnlineAudioUrlFetchedAtRef.current = null;
                reloadAudioSrc(loaded.blobUrl);
                return { recovered: true };
            }

            if (isNavidromePlaybackSong(song)) {
                const config = getNavidromeConfig();
                if (!config) {
                    return {
                        recovered: false,
                        reason: 'navidrome-unconfigured',
                        messageKey: 'foliaPlaylist.navidromeUnconfigured',
                    };
                }

                const carrier = resolveNavidromePlaybackCarrier(song);
                if (!carrier?.navidromeData.id) {
                    return {
                        recovered: false,
                        reason: 'navidrome-invalid-song',
                        messageKey: 'status.noAudioSourceAvailable',
                    };
                }

                try {
                    const loaded = loadNavidromeSongAudio(config, carrier);
                    if (blobUrlRef.current) {
                        URL.revokeObjectURL(blobUrlRef.current);
                        blobUrlRef.current = null;
                    }
                    pendingResumeTimeRef.current = resolveNextPendingResumeTime(
                        pendingResumeTimeRef.current,
                        resumeAt,
                        audioRef.current?.currentTime,
                    );
                    shouldAutoPlayRef.current = autoplay && (shouldAutoplay?.() ?? true);
                    currentOnlineAudioUrlFetchedAtRef.current = null;
                    reloadAudioSrc(loaded.streamUrl);
                    return { recovered: true };
                } catch (error) {
                    console.error('[NonOnlineRecovery] Failed to build Navidrome stream URL', error);
                    return {
                        recovered: false,
                        reason: 'unknown',
                        messageKey: 'status.playbackError',
                        error,
                    };
                }
            }

            return { recovered: false, reason: 'unsupported' };
        })().finally(() => {
            inFlightRecoveries.delete(recoveryKey);
        });

        inFlightRecoveries.set(recoveryKey, task);
        return task;
    };

    return {
        recoverNonOnlinePlaybackSource,
    };
};
