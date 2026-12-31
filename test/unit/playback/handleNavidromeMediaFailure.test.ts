import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleNavidromeMediaFailure } from '@/components/app/playback/handleNavidromeMediaFailure';
import { askForSong, startOfAskedSong } from '@/components/app/playback/currentSong';
import type {
    NonOnlineRecovery,
    NonOnlineRecoveryOptions,
} from '@/components/app/playback/restore/createNonOnlineRecoveryController';
import type { PlaybackFailureSkipOptions } from '@/components/app/playback/start/usePlaybackQueueController';
import { recordAndroidNetworkState, resetAndroidNetworkStateForTests } from '@/services/androidNetworkState';
import { mediaFailureOf, type OnlineFailure } from '@/services/onlineMusic/failure/onlineFailureCase';
import { getPlaybackSongKey } from '@/utils/appPlaybackGuards';
import type { SongResult } from '@/types';

// test/unit/playback/handleNavidromeMediaFailure.test.ts
// Verifies Navidrome `<audio>` and HLS media failure classification, offline bypass, single-shot
// online stream rebuild loop guard, configuration/invalid-song mapping, and retry closure behavior.

const navidromeSong = {
    id: 'navidrome:track-42',
    name: 'Navidrome Track',
    artists: [{ id: 'ar-1', name: 'Artist' }],
    album: { id: 'al-1', name: 'Album' },
    durationMs: 240_000,
    isNavidrome: true as const,
    navidromeData: {
        id: 'track-42',
        title: 'Navidrome Track',
        artist: 'Artist',
        album: 'Album',
        duration: 240,
    },
    sourceRef: { kind: 'navidrome' as const, mediaId: 'track-42' },
} as unknown as SongResult;

const otherNavidromeSong = {
    id: 'navidrome:track-99',
    name: 'Other Navidrome Track',
    artists: [{ id: 'ar-2', name: 'Artist 2' }],
    album: { id: 'al-2', name: 'Album 2' },
    durationMs: 180_000,
    isNavidrome: true as const,
    navidromeData: {
        id: 'track-99',
        title: 'Other Navidrome Track',
        artist: 'Artist 2',
        album: 'Album 2',
        duration: 180,
    },
    sourceRef: { kind: 'navidrome' as const, mediaId: 'track-99' },
} as unknown as SongResult;

const songKey = getPlaybackSongKey(navidromeSong);

const audioWithError = (code: number | null, currentTime = 42): HTMLAudioElement => ({
    error: code === null ? null : { code },
    currentTime,
}) as unknown as HTMLAudioElement;

const setup = (results: NonOnlineRecovery[]) => {
    const recover = vi.fn<(options: NonOnlineRecoveryOptions) => Promise<NonOnlineRecovery>>();
    for (const result of results) recover.mockResolvedValueOnce(result);
    const skip = vi.fn<(shown?: OnlineFailure, options?: PlaybackFailureSkipOptions) => void>();
    const lastAudioRecoverySourceRef = { current: null as string | null };
    return { recover, skip, lastAudioRecoverySourceRef };
};

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('handleNavidromeMediaFailure', () => {
    let start = 0;

    beforeEach(() => {
        resetAndroidNetworkStateForTests();
        recordAndroidNetworkState({ seq: 1, connected: true, validated: true, transport: 'wifi', reason: 'initial' });
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        askForSong(navidromeSong);
        start = startOfAskedSong();
    });

    afterEach(() => {
        resetAndroidNetworkStateForTests();
        vi.restoreAllMocks();
    });

    it('ignores MEDIA_ERR_ABORTED', async () => {
        const deps = setup([]);
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(1, 30),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: deps.recover,
            skipAfterPlaybackFailure: deps.skip,
            lastAudioRecoverySourceRef: deps.lastAudioRecoverySourceRef,
        });

        expect(deps.recover).not.toHaveBeenCalled();
        expect(deps.skip).not.toHaveBeenCalled();
    });

    it('skips immediate reload when definitely offline on MEDIA_ERR_NETWORK and delegates with breakpoint', async () => {
        recordAndroidNetworkState({ seq: 2, connected: false, validated: false, transport: 'none', reason: 'lost' });
        const deps = setup([]);

        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 64.5),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: deps.recover,
            skipAfterPlaybackFailure: deps.skip,
            lastAudioRecoverySourceRef: deps.lastAudioRecoverySourceRef,
        });

        expect(deps.recover).not.toHaveBeenCalled();
        expect(deps.skip).toHaveBeenCalledTimes(1);
        expect(deps.skip).toHaveBeenCalledWith(
            mediaFailureOf({ code: 2 }, undefined),
            {
                failedSongKey: songKey,
                failedStart: start,
                retry: expect.any(Function),
                failedAtMs: expect.any(Number),
                originatedFromMediaNetworkError: true,
                transportIntent: expect.any(Object),
                resumeTimeSec: 64.5,
            },
        );
    });

    it('attempts one immediate stream rebuild when online on MEDIA_ERR_NETWORK and prevents infinite reload loops', async () => {
        const deps = setup([{ recovered: true }]);

        // First online network error -> attempts one immediate stream rebuild.
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 51.2),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: deps.recover,
            skipAfterPlaybackFailure: deps.skip,
            lastAudioRecoverySourceRef: deps.lastAudioRecoverySourceRef,
        });

        expect(deps.recover).toHaveBeenCalledTimes(1);
        expect(deps.recover).toHaveBeenCalledWith({
            song: navidromeSong,
            resumeAt: 51.2,
            autoplay: true,
        });
        expect(deps.skip).not.toHaveBeenCalled();

        // Second consecutive error before playback succeeds (onPlaying hasn't cleared ref) -> skips rebuild, hands off to queue.
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 51.2),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: deps.recover,
            skipAfterPlaybackFailure: deps.skip,
            lastAudioRecoverySourceRef: deps.lastAudioRecoverySourceRef,
        });

        expect(deps.recover).toHaveBeenCalledTimes(1);
        expect(deps.skip).toHaveBeenCalledTimes(1);
        expect(deps.skip).toHaveBeenCalledWith(
            expect.objectContaining({ case: 'unreachable', operation: 'media' }),
            expect.objectContaining({
                failedSongKey: songKey,
                failedStart: start,
                originatedFromMediaNetworkError: true,
                resumeTimeSec: 51.2,
            }),
        );
    });

    it('maps navidrome-unconfigured to not-configured and navidrome-invalid-song to no-audio', async () => {
        const unconfiguredDeps = setup([{ recovered: false, reason: 'navidrome-unconfigured' }]);
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 20),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: unconfiguredDeps.recover,
            skipAfterPlaybackFailure: unconfiguredDeps.skip,
            lastAudioRecoverySourceRef: unconfiguredDeps.lastAudioRecoverySourceRef,
        });

        expect(unconfiguredDeps.skip).toHaveBeenCalledWith(
            expect.objectContaining({ case: 'not-configured', operation: 'audio' }),
            expect.objectContaining({
                originatedFromMediaNetworkError: false,
            }),
        );

        const invalidDeps = setup([{ recovered: false, reason: 'navidrome-invalid-song' }]);
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 20),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: invalidDeps.recover,
            skipAfterPlaybackFailure: invalidDeps.skip,
            lastAudioRecoverySourceRef: invalidDeps.lastAudioRecoverySourceRef,
        });

        expect(invalidDeps.skip).toHaveBeenCalledWith(
            expect.objectContaining({ case: 'no-audio', operation: 'audio' }),
            expect.objectContaining({
                originatedFromMediaNetworkError: false,
            }),
        );
    });

    it('does not rebuild or mark network recovery for non-network media errors (MEDIA_ERR_DECODE / HLS 403)', async () => {
        const decodeDeps = setup([]);
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(3, 18),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: decodeDeps.recover,
            skipAfterPlaybackFailure: decodeDeps.skip,
            lastAudioRecoverySourceRef: decodeDeps.lastAudioRecoverySourceRef,
        });

        expect(decodeDeps.recover).not.toHaveBeenCalled();
        expect(decodeDeps.skip).toHaveBeenCalledWith(
            expect.objectContaining({ case: 'audio-unplayable', operation: 'media' }),
            expect.objectContaining({
                originatedFromMediaNetworkError: false,
            }),
        );

        const hlsForbiddenDeps = setup([]);
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(null, 0),
            song: navidromeSong,
            autoplay: true,
            hlsError: {
                type: 'networkError',
                details: 'manifestLoadError',
                fatal: true,
                httpStatus: 403,
                resumeTimeSec: 15,
            },
            recoverNonOnlinePlaybackSource: hlsForbiddenDeps.recover,
            skipAfterPlaybackFailure: hlsForbiddenDeps.skip,
            lastAudioRecoverySourceRef: hlsForbiddenDeps.lastAudioRecoverySourceRef,
        });

        expect(hlsForbiddenDeps.recover).not.toHaveBeenCalled();
        expect(hlsForbiddenDeps.skip).toHaveBeenCalledWith(
            expect.objectContaining({ case: 'audio-unplayable', operation: 'media' }),
            expect.objectContaining({
                originatedFromMediaNetworkError: false,
                resumeTimeSec: 15,
            }),
        );
    });

    it('uses pre-captured HLS resumeTimeSec and refreshes failedAtMs/transportIntent on repeated retry', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-01-01T00:00:10.000Z'));
            recordAndroidNetworkState({ seq: 2, connected: false, validated: false, transport: 'none', reason: 'lost' });
            const deps = setup([
                { recovered: false, reason: 'unknown' },
                { recovered: true },
            ]);

            await handleNavidromeMediaFailure({
                audioElement: audioWithError(null, 0),
                song: navidromeSong,
                autoplay: true,
                hlsError: {
                    type: 'networkError',
                    details: 'fragLoadError',
                    fatal: true,
                    resumeTimeSec: 94.5,
                },
                recoverNonOnlinePlaybackSource: deps.recover,
                skipAfterPlaybackFailure: deps.skip,
                lastAudioRecoverySourceRef: deps.lastAudioRecoverySourceRef,
            });

            expect(deps.skip).toHaveBeenCalledTimes(1);
            const firstOptions = deps.skip.mock.calls[0][1]!;
            expect(firstOptions.resumeTimeSec).toBe(94.5);
            expect(firstOptions.originatedFromMediaNetworkError).toBe(true);
            const firstFailedAtMs = firstOptions.failedAtMs;

            // Advance clock and invoke retry -> fails once and re-delegates with refreshed failedAtMs.
            vi.advanceTimersByTime(5_000);
            firstOptions.retry!();
            await Promise.resolve();
            await Promise.resolve();

            expect(deps.recover).toHaveBeenNthCalledWith(1, {
                song: navidromeSong,
                resumeAt: 94.5,
                autoplay: true,
            });
            expect(deps.skip).toHaveBeenCalledTimes(2);
            const secondOptions = deps.skip.mock.calls[1][1]!;
            expect(secondOptions.failedAtMs).toBe((firstFailedAtMs ?? 0) + 5_000);
            expect(secondOptions.retry).toBe(firstOptions.retry);
            expect(secondOptions.resumeTimeSec).toBe(94.5);

            // Second retry recovers -> no additional skipAfterPlaybackFailure call.
            secondOptions.retry!();
            await Promise.resolve();
            await Promise.resolve();
            expect(deps.recover).toHaveBeenCalledTimes(2);
            expect(deps.skip).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it('drops retry and recovery handoff when the user switches to another song', async () => {
        recordAndroidNetworkState({ seq: 2, connected: false, validated: false, transport: 'none', reason: 'lost' });
        const deps = setup([{ recovered: false, reason: 'unknown' }]);

        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 33),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: deps.recover,
            skipAfterPlaybackFailure: deps.skip,
            lastAudioRecoverySourceRef: deps.lastAudioRecoverySourceRef,
        });

        const retry = deps.skip.mock.calls[0][1]!.retry!;
        askForSong(otherNavidromeSong);
        retry();
        await flush();

        expect(deps.recover).not.toHaveBeenCalled();
        expect(deps.skip).toHaveBeenCalledTimes(1);
    });
});
