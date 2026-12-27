import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    hasMediaElementSource,
    isPlaybackAbortError,
    isPlaybackNotAllowedError,
    logPlaybackFailure,
} from '@/utils/playbackFailure';

// test/unit/utils/playbackFailure.test.ts
// Verifies media error classifiers, 4-level media source guards, and structured
// `[PlaybackFailure]` log redaction & fallback priority contracts.

describe('playbackFailure error classifiers', () => {
    it('classifies AbortError across DOMException, Error, plain objects, and rejects non-objects', () => {
        expect(isPlaybackAbortError(new DOMException('interrupted', 'AbortError'))).toBe(true);
        const err = new Error('aborted');
        err.name = 'AbortError';
        expect(isPlaybackAbortError(err)).toBe(true);
        expect(isPlaybackAbortError({ name: 'AbortError' })).toBe(true);

        expect(isPlaybackAbortError(new DOMException('blocked', 'NotAllowedError'))).toBe(false);
        expect(isPlaybackAbortError({ name: '' })).toBe(false);
        expect(isPlaybackAbortError({ name: 123 })).toBe(false);
        expect(isPlaybackAbortError('AbortError')).toBe(false);
        expect(isPlaybackAbortError(null)).toBe(false);
        expect(isPlaybackAbortError(undefined)).toBe(false);
    });

    it('classifies NotAllowedError across DOMException, Error, plain objects, and rejects non-objects', () => {
        expect(isPlaybackNotAllowedError(new DOMException('gesture needed', 'NotAllowedError'))).toBe(true);
        const err = new Error('autoplay blocked');
        err.name = 'NotAllowedError';
        expect(isPlaybackNotAllowedError(err)).toBe(true);
        expect(isPlaybackNotAllowedError({ name: 'NotAllowedError' })).toBe(true);

        expect(isPlaybackNotAllowedError(new DOMException('aborted', 'AbortError'))).toBe(false);
        expect(isPlaybackNotAllowedError({ name: '' })).toBe(false);
        expect(isPlaybackNotAllowedError(42)).toBe(false);
        expect(isPlaybackNotAllowedError(null)).toBe(false);
        expect(isPlaybackNotAllowedError(undefined)).toBe(false);
    });
});

describe('hasMediaElementSource', () => {
    const makeAudio = (fields: {
        currentSrc?: string | null;
        hlsSrc?: string | null;
        attrSrc?: string | null;
    }) => ({
        currentSrc: fields.currentSrc ?? '',
        getAttribute: (name: string) => {
            if (name === 'data-folia-hls-src') return fields.hlsSrc ?? null;
            if (name === 'src') return fields.attrSrc ?? null;
            return null;
        },
    });

    it('checks storeAudioSrc, currentSrc, data-folia-hls-src, and src attribute in order', () => {
        expect(hasMediaElementSource(null, 'https://example.com/store.mp3')).toBe(true);
        expect(hasMediaElementSource(makeAudio({ currentSrc: 'https://example.com/current.mp3' }), '   ')).toBe(true);
        expect(hasMediaElementSource(makeAudio({ hlsSrc: 'https://example.com/playlist.m3u8' }), null)).toBe(true);
        expect(hasMediaElementSource(makeAudio({ attrSrc: 'blob:local-track' }), '')).toBe(true);
    });

    it('returns false when all four sources are missing or whitespace-only', () => {
        expect(hasMediaElementSource(null, null)).toBe(false);
        expect(hasMediaElementSource(undefined, '   \t\n ')).toBe(false);
        expect(hasMediaElementSource({ currentSrc: '   ' }, '')).toBe(false);
        expect(hasMediaElementSource(makeAudio({ currentSrc: ' ', hlsSrc: '\t', attrSrc: '  ' }), ' ')).toBe(false);
    });
});

describe('logPlaybackFailure', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('resolves provider, code, and reason with exact fallback priority', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        // Explicit providerId beats song.sourceRef; explicit code & reason beat error/mediaElement.
        const cause = new DOMException('dom reason', 'NotSupportedError');
        logPlaybackFailure({
            stage: 'autoplay',
            song: {
                id: 42,
                name: 'Track A',
                sourceRef: { kind: 'online', providerId: 'netease', mediaId: '42' },
            },
            providerId: 'qq',
            code: 'CUSTOM_CODE',
            reason: '  explicit reason  ',
            error: cause,
            mediaElement: {
                paused: true,
                ended: false,
                readyState: 2,
                networkState: 3,
                error: { code: 4, message: 'media msg' },
            },
            willAutoSkip: true,
        });

        expect(warnSpy).toHaveBeenCalledTimes(1);
        const [summary, payload, trailingError] = warnSpy.mock.calls[0];
        expect(summary).toBe('[PlaybackFailure] stage=autoplay songId=42 code=CUSTOM_CODE reason=explicit reason');
        expect(payload).toEqual({
            stage: 'autoplay',
            songId: '42',
            songName: 'Track A',
            provider: 'qq',
            code: 'CUSTOM_CODE',
            reason: 'explicit reason',
            willAutoSkip: true,
            errorName: 'NotSupportedError',
            paused: true,
            ended: false,
            readyState: 2,
            networkState: 3,
            mediaErrorCode: 4,
        });
        expect(trailingError).toBe(cause);

        // Fallback chain: song.sourceRef online providerId, mediaElement.error.code, parsedError.message.
        warnSpy.mockClear();
        const plainErr = Object.assign(new Error('plain err message'), { code: 'E_DECODE' });
        logPlaybackFailure({
            stage: 'media-error',
            song: {
                id: 's-2',
                name: 'Track B',
                sourceRef: { kind: 'online', providerId: 'netease', mediaId: 's-2' },
            },
            error: plainErr,
            mediaElement: { error: { code: 3, message: 'decode err' } },
        });
        expect(warnSpy.mock.calls[0][1]).toMatchObject({
            provider: 'netease',
            code: '3',
            reason: 'plain err message',
            errorName: 'Error',
            paused: null,
            ended: null,
            readyState: null,
            networkState: null,
            mediaErrorCode: 3,
        });

        // Fallback chain: non-online sourceRef kind, non-'Error' error.name as code, mediaElement.error.message as reason.
        warnSpy.mockClear();
        logPlaybackFailure({
            stage: 'resume',
            song: {
                id: 'loc-1',
                name: 'Local Track',
                sourceRef: { kind: 'local', mediaId: 'loc-1' },
            },
            error: new DOMException('', 'NotAllowedError'),
            mediaElement: { error: { message: 'element error text' } },
        });
        expect(warnSpy.mock.calls[0][1]).toMatchObject({
            provider: 'local',
            code: 'NotAllowedError',
            reason: 'element error text',
        });

        // Fallback chain: Error with custom code when error.name === 'Error'; unknown when nothing provided.
        warnSpy.mockClear();
        logPlaybackFailure({
            stage: 'resolve-url',
            error: Object.assign(new Error(''), { code: 'E_NET' }),
        });
        expect(warnSpy.mock.calls[0][1]).toMatchObject({
            songId: null,
            songName: null,
            provider: null,
            code: 'E_NET',
            reason: 'unknown',
        });

        // Without error: trailing argument is omitted and unknown defaults apply.
        warnSpy.mockClear();
        logPlaybackFailure({ stage: 'resume-no-source' });
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0]).toHaveLength(2);
        expect(warnSpy.mock.calls[0][0]).toBe('[PlaybackFailure] stage=resume-no-source songId=- code=unknown reason=unknown');
        expect(warnSpy.mock.calls[0][1]).toEqual({
            stage: 'resume-no-source',
            songId: null,
            songName: null,
            provider: null,
            code: 'unknown',
            reason: 'unknown',
        });
    });

    it('never leaks URLs, auth tokens, or cookies into summary or structured payload', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const secretUrl = 'https://secret.cdn.example.com/stream.flac?token=TOP_SECRET_TOKEN_999';
        const secretCookie = 'MUSIC_U=SUPER_SECRET_COOKIE_VALUE';

        // Even if extra sensitive fields sit on song or mediaElement objects at runtime,
        // logPlaybackFailure only picks safe allowlisted fields.
        const songWithSecrets = {
            id: '99',
            name: 'Safe Title',
            sourceRef: { kind: 'navidrome' as const, mediaId: '99' },
            url: secretUrl,
            cookie: secretCookie,
        };
        const mediaWithSecrets = {
            paused: false,
            ended: false,
            readyState: 1,
            networkState: 2,
            currentSrc: secretUrl,
            src: secretUrl,
            error: { code: 4, message: 'MEDIA_ERR_SRC_NOT_SUPPORTED' },
        };

        logPlaybackFailure({
            stage: 'media-error',
            song: songWithSecrets,
            mediaElement: mediaWithSecrets,
            willAutoSkip: false,
        });

        const [summary, payload] = warnSpy.mock.calls[0];
        const serialized = `${String(summary)} ${JSON.stringify(payload)}`;
        expect(serialized).not.toContain('secret.cdn.example.com');
        expect(serialized).not.toContain('TOP_SECRET_TOKEN_999');
        expect(serialized).not.toContain('SUPER_SECRET_COOKIE_VALUE');
        expect(serialized).not.toContain('currentSrc');
    });
});
