import { afterEach, describe, expect, it, vi } from 'vitest';
import { omni } from '@/services/onlineMusic/omni';
import { registerOnlineMusicProvider, unregisterOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import { onlineFailureOf } from '@/services/onlineMusic/failure/onlineFailureCase';
import type { UnifiedSong } from '@/types';
import type { OnlineExternalPlaybackProvider, OnlineMusicProvider, ProviderCapabilities } from '@/types/onlineMusic';
import { OnlineProviderError } from '@/types/onlineMusic';

// test/unit/onlineMusic/omniExternalPlayback.test.ts
// Unit tests for external playback lifecycle/control methods and word-by-word lyric preference.

const providerId = 'omni-external-playback-test';

const baseCapabilities: ProviderCapabilities = {
    search: false,
    playback: false,
    externalPlayback: true,
    lyrics: true,
    auth: false,
    userLibrary: false,
    playlists: false,
    albums: false,
    artists: false,
    recommendations: false,
    mutations: false,
    wordByWordLyrics: true,
};

const makeSong = (id: string, owner = providerId): UnifiedSong => ({
    id,
    name: `Track ${id}`,
    artists: [{ id: 'a1', name: 'Artist' }],
    album: { id: 'al1', name: 'Album' },
    durationMs: 210_000,
    sourceRef: { kind: 'online', providerId: owner, mediaId: id },
});

const makeExternalPlayback = (
    overrides: Partial<OnlineExternalPlaybackProvider> = {},
): OnlineExternalPlaybackProvider => ({
    play: vi.fn(async () => undefined),
    pause: vi.fn(async () => undefined),
    resume: vi.fn(async () => undefined),
    seek: vi.fn(async () => undefined),
    getStatus: vi.fn(async () => ({ mediaId: '1', isPlaying: true, positionMs: 12_000, durationMs: 210_000, ended: false })),
    isStatusForSong: vi.fn(() => true),
    ...overrides,
});

const makeProvider = (overrides: Partial<OnlineMusicProvider> = {}): OnlineMusicProvider => ({
    id: providerId,
    displayName: 'External Playback Test',
    capabilities: baseCapabilities,
    normalizeSong: () => makeSong('1'),
    ...overrides,
});

afterEach(() => {
    unregisterOnlineMusicProvider(providerId);
});

describe('omni external playback and lyric preference methods', () => {
    it('delegates adoptExternalPlayback, isExternalPlaybackPrepared, prepareExternalPlaybackQueue, resume, volume, and repeatOne', async () => {
        const current = makeSong('1');
        const upcoming = [makeSong('2'), makeSong('3')];
        const adopt = vi.fn();
        const isPrepared = vi.fn(() => true);
        const prepareNext = vi.fn(async () => undefined);
        const resume = vi.fn(async () => undefined);
        const setVolume = vi.fn(async () => undefined);
        const setRepeatOne = vi.fn(async () => undefined);

        registerOnlineMusicProvider(makeProvider({
            externalPlayback: makeExternalPlayback({
                adopt,
                isPrepared,
                prepareNext,
                resume,
                setVolume,
                setRepeatOne,
            }),
        }));

        omni.adoptExternalPlayback(current);
        expect(adopt).toHaveBeenCalledWith(current);

        expect(omni.isExternalPlaybackPrepared(current)).toBe(true);
        expect(isPrepared).toHaveBeenCalledWith(current);

        await omni.prepareExternalPlaybackQueue(current, upcoming);
        expect(prepareNext).toHaveBeenCalledWith(current, upcoming);

        await omni.resumeExternalPlayback(current);
        expect(resume).toHaveBeenCalledWith(current);

        await omni.setExternalPlaybackVolume(current, 0.75);
        expect(setVolume).toHaveBeenCalledWith(0.75, current);

        await omni.setExternalPlaybackRepeatOne(current, true);
        expect(setRepeatOne).toHaveBeenCalledWith(true, current);
    });

    it('treats optional external playback hooks as no-ops and rejects unsupported resumeExternalPlayback', async () => {
        const current = makeSong('1');
        registerOnlineMusicProvider(makeProvider({
            externalPlayback: makeExternalPlayback(),
        }));

        expect(() => omni.adoptExternalPlayback(current)).not.toThrow();
        expect(omni.isExternalPlaybackPrepared(current)).toBe(false);
        await expect(omni.prepareExternalPlaybackQueue(current, [])).resolves.toBeUndefined();
        await expect(omni.setExternalPlaybackVolume(current, 0.5)).resolves.toBeUndefined();
        await expect(omni.setExternalPlaybackRepeatOne(current, false)).resolves.toBeUndefined();

        unregisterOnlineMusicProvider(providerId);
        registerOnlineMusicProvider(makeProvider({ externalPlayback: undefined }));
        await expect(omni.resumeExternalPlayback(current)).rejects.toMatchObject({
            code: 'unsupported',
            providerId,
        });
    });

    it('attaches provider failure descriptions when external playback calls fail', async () => {
        const current = makeSong('1');
        const failure = new OnlineProviderError('network', 'device offline', providerId);
        registerOnlineMusicProvider(makeProvider({
            describeFailure: () => ({ kind: 'network', httpStatus: 503 }),
            externalPlayback: makeExternalPlayback({
                resume: vi.fn(async () => {
                    throw failure;
                }),
            }),
        }));

        let caught: unknown;
        try {
            await omni.resumeExternalPlayback(current);
        } catch (error) {
            caught = error;
        }
        expect(caught).toBe(failure);
        expect(onlineFailureOf({ operation: 'audio', providerId }, { error: caught })).toMatchObject({
            case: 'unreachable',
            facts: {
                errorCode: 'network',
                httpStatus: 503,
            },
        });
    });

    it('reports prefersOwnWordByWordLyrics from provider lyrics metadata', () => {
        const current = makeSong('1');
        registerOnlineMusicProvider(makeProvider({
            lyrics: {
                getLyrics: async () => ({ lyrics: { lines: [] }, isPureMusic: false }),
                prefersOwnWordByWord: true,
            },
        }));
        expect(omni.prefersOwnWordByWordLyrics(current)).toBe(true);

        unregisterOnlineMusicProvider(providerId);
        registerOnlineMusicProvider(makeProvider({
            lyrics: {
                getLyrics: async () => ({ lyrics: { lines: [] }, isPureMusic: false }),
            },
        }));
        expect(omni.prefersOwnWordByWordLyrics(current)).toBe(false);
    });
});
