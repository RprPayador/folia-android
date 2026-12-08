import type { SongResult } from '../types';
import { codeText, errorFields } from './errorText';

// src/utils/playbackFailure.ts
// Shared DOM media play() error classifiers, source presence guards, and structured `[PlaybackFailure]` logging.

export type PlaybackFailureStage =
    | 'resolve-url'
    | 'autoplay'
    | 'resume'
    | 'resume-no-source'
    | 'seek-play'
    | 'media-error'
    | 'native-action';

export type PlaybackFailureMediaSnapshot = {
    paused?: boolean;
    ended?: boolean;
    readyState?: number;
    networkState?: number;
    currentTime?: number;
    error?: { code?: number; message?: string } | null;
};

export interface PlaybackFailureLogInput {
    stage: PlaybackFailureStage;
    song?: Pick<SongResult, 'id' | 'name' | 'sourceRef'> | null;
    providerId?: string | null;
    code?: string | number | null;
    reason?: string | null;
    error?: unknown;
    mediaElement?: PlaybackFailureMediaSnapshot | null;
    willAutoSkip?: boolean;
}

const errorNameOf = (error: unknown): string | null => {
    if (error instanceof DOMException || error instanceof Error) {
        return error.name || null;
    }
    if (typeof error === 'object' && error !== null && 'name' in error) {
        const name = (error as { name?: unknown }).name;
        return typeof name === 'string' && name.length > 0 ? name : null;
    }
    return null;
};

/** True when a media `.play()` rejection is an `AbortError` (interrupted by pause, load, or browser policy). */
export const isPlaybackAbortError = (error: unknown): boolean => errorNameOf(error) === 'AbortError';

/** True when a media `.play()` rejection is a `NotAllowedError` (autoplay blocked without user gesture). */
export const isPlaybackNotAllowedError = (error: unknown): boolean => errorNameOf(error) === 'NotAllowedError';

/** True when either the playback store or the `<audio>` element currently holds a non-empty source URL. */
export const hasMediaElementSource = (
    audio: { currentSrc?: string | null; getAttribute?: (name: string) => string | null } | null | undefined,
    storeAudioSrc?: string | null,
): boolean => {
    if (typeof storeAudioSrc === 'string' && storeAudioSrc.trim().length > 0) {
        return true;
    }
    if (!audio) {
        return false;
    }
    if (typeof audio.currentSrc === 'string' && audio.currentSrc.trim().length > 0) {
        return true;
    }
    if (typeof audio.getAttribute === 'function') {
        const hlsSrc = audio.getAttribute('data-folia-hls-src');
        if (typeof hlsSrc === 'string' && hlsSrc.trim().length > 0) {
            return true;
        }
        const attrSrc = audio.getAttribute('src');
        return typeof attrSrc === 'string' && attrSrc.trim().length > 0;
    }
    return false;
};

const providerOfSong = (song: Pick<SongResult, 'sourceRef'> | null | undefined): string | null => {
    const ref = song?.sourceRef;
    if (!ref) return null;
    return ref.kind === 'online' ? ref.providerId : ref.kind;
};

const extractErrorInfo = (error: unknown): { name: string; message: string; code?: string } => {
    const parsed = errorFields(error);
    const name = errorNameOf(error) ?? parsed.name;
    let message = '';
    if (error instanceof DOMException || error instanceof Error) {
        message = error.message;
    } else if (typeof error === 'object' && error !== null && 'message' in error) {
        const rawMessage = (error as { message?: unknown }).message;
        if (typeof rawMessage === 'string') {
            message = rawMessage;
        }
    }
    if (!message && parsed.message && parsed.message !== '{}') {
        message = parsed.message;
    }
    const rawCode = typeof error === 'object' && error !== null && 'code' in error
        ? codeText((error as { code?: unknown }).code)
        : undefined;
    return {
        name,
        message,
        ...(parsed.code !== undefined ? { code: parsed.code } : rawCode !== undefined ? { code: rawCode } : {}),
    };
};

/**
 * Emits a structured `[PlaybackFailure]` diagnostic entry without exposing URLs, tokens, or cookies.
 * Passes the original error object as the trailing argument so session logs retain stack traces.
 */
export const logPlaybackFailure = ({
    stage,
    song,
    providerId,
    code,
    reason,
    error,
    mediaElement,
    willAutoSkip,
}: PlaybackFailureLogInput): void => {
    const parsedError = error !== undefined ? extractErrorInfo(error) : null;
    const songId = song?.id !== undefined ? String(song.id) : null;
    const resolvedProvider = providerId ?? providerOfSong(song);
    const resolvedCode = codeText(code)
        ?? codeText(mediaElement?.error?.code)
        ?? (parsedError?.name && parsedError.name !== 'Error' ? parsedError.name : undefined)
        ?? parsedError?.code
        ?? 'unknown';
    const resolvedReason = (typeof reason === 'string' && reason.trim().length > 0 ? reason.trim() : null)
        ?? (parsedError?.message ? parsedError.message : null)
        ?? (mediaElement?.error?.message ? mediaElement.error.message : null)
        ?? 'unknown';

    const payload: Record<string, unknown> = {
        stage,
        songId,
        songName: song?.name ?? null,
        provider: resolvedProvider,
        code: resolvedCode,
        reason: resolvedReason,
    };

    if (typeof willAutoSkip === 'boolean') {
        payload.willAutoSkip = willAutoSkip;
    }
    if (parsedError) {
        payload.errorName = parsedError.name;
    }
    if (mediaElement) {
        payload.paused = mediaElement.paused ?? null;
        payload.ended = mediaElement.ended ?? null;
        payload.readyState = mediaElement.readyState ?? null;
        payload.networkState = mediaElement.networkState ?? null;
        payload.mediaErrorCode = mediaElement.error?.code ?? null;
    }

    const summary = `[PlaybackFailure] stage=${stage} songId=${songId ?? '-'} code=${resolvedCode} reason=${resolvedReason}`;
    if (error !== undefined) {
        console.warn(summary, payload, error);
    } else {
        console.warn(summary, payload);
    }
};
