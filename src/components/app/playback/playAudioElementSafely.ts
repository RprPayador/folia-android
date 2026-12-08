import type { RefObject } from 'react';
import { PlayerState, type SongResult, type StatusMessage } from '../../../types';
import {
    hasMediaElementSource,
    isPlaybackAbortError,
    isPlaybackNotAllowedError,
    logPlaybackFailure,
} from '../../../utils/playbackFailure';

// src/components/app/playback/playAudioElementSafely.ts
// Guards seek-triggered `.play()` calls so missing sources, AbortError races, and rejections never
// leave the UI stuck in PLAYING or escape as unhandled promise rejections.

type StatusMessageUpdater = StatusMessage | null | ((prev: StatusMessage | null) => StatusMessage | null);

export interface PlayAudioAfterSeekParams {
    audioElement: HTMLAudioElement;
    audioRef: RefObject<HTMLAudioElement | null>;
    audioSrc: string | null;
    song: SongResult | null;
    setPlayerState: (state: PlayerState) => void;
    setStatusMessage: (next: StatusMessageUpdater) => void;
    t: (key: string) => string;
}

const seekPlayGenerations = new WeakMap<HTMLAudioElement, number>();

/**
 * Starts playback after a seek on a paused element, handling missing sources and async `.play()`
 * rejections cleanly without optimistic PLAYING writes or unhandled promise rejections.
 */
export const playAudioElementAfterSeek = ({
    audioElement,
    audioRef,
    audioSrc,
    song,
    setPlayerState,
    setStatusMessage,
    t,
}: PlayAudioAfterSeekParams): Promise<boolean> => {
    if (!hasMediaElementSource(audioElement, audioSrc)) {
        logPlaybackFailure({
            stage: 'seek-play',
            song,
            code: 'NO_SOURCE',
            reason: 'no-audio-source',
            mediaElement: audioElement,
        });
        setStatusMessage(prev => (prev?.persistent ? prev : { type: 'error', text: t('status.noAudioSourceAvailable') }));
        setPlayerState(PlayerState.PAUSED);
        return Promise.resolve(false);
    }

    const generation = (seekPlayGenerations.get(audioElement) ?? 0) + 1;
    seekPlayGenerations.set(audioElement, generation);
    const expectedSrc = audioSrc || audioElement.currentSrc || audioElement.getAttribute('src') || null;
    const isCurrent = () => {
        if (seekPlayGenerations.get(audioElement) !== generation) return false;
        if (audioRef.current !== audioElement) return false;
        const liveSrc = audioElement.getAttribute('src') || audioElement.currentSrc || null;
        return expectedSrc === null || liveSrc === expectedSrc || audioElement.currentSrc === expectedSrc;
    };

    return Promise.resolve(audioElement.play())
        .then(() => {
            if (!isCurrent() || audioElement.paused || audioElement.ended) {
                return false;
            }
            setPlayerState(PlayerState.PLAYING);
            return true;
        })
        .catch((error: unknown) => {
            if (!isCurrent()) {
                return false;
            }
            if (!audioElement.paused && !audioElement.ended) {
                setPlayerState(PlayerState.PLAYING);
                return true;
            }
            if (isPlaybackAbortError(error)) {
                logPlaybackFailure({
                    stage: 'seek-play',
                    song,
                    code: 'AbortError',
                    error,
                    mediaElement: audioElement,
                });
                setPlayerState(PlayerState.PAUSED);
                return false;
            }
            if (isPlaybackNotAllowedError(error)) {
                logPlaybackFailure({
                    stage: 'seek-play',
                    song,
                    code: 'NotAllowedError',
                    error,
                    mediaElement: audioElement,
                });
                setStatusMessage({ type: 'info', text: t('status.clickToPlay') });
                setPlayerState(PlayerState.PAUSED);
                return false;
            }
            logPlaybackFailure({
                stage: 'seek-play',
                song,
                error,
                mediaElement: audioElement,
            });
            setStatusMessage(prev => (prev?.persistent ? prev : { type: 'error', text: t('status.playbackError') }));
            setPlayerState(PlayerState.PAUSED);
            return false;
        });
};
