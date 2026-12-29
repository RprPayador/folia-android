import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    handleNavidromeMediaFailure,
    resetNavidromeMediaFailureStateForTests,
} from '@/components/app/playback/handleNavidromeMediaFailure';
import { askForSong, askedSongKeyRef, startOfAskedSong } from '@/components/app/playback/currentSong';
import type {
    NonOnlineRecovery,
    NonOnlineRecoveryOptions,
} from '@/components/app/playback/restore/createNonOnlineRecoveryController';
import {
    BUFFERED_NETWORK_RESUME_DELAY_MS,
    createNetworkResumeController,
    RECENT_NETWORK_TRANSITION_WINDOW_MS,
} from '@/components/app/playback/start/networkResumeBuffer';
import type { PlaybackFailureSkipOptions } from '@/components/app/playback/start/usePlaybackQueueController';
import {
    isNetworkDefinitelyOffline,
    isPendingNetworkRecoveryActive,
    recordAndroidNetworkState,
    resetAndroidNetworkStateForTests,
} from '@/services/androidNetworkState';
import {
    shouldPauseForNetworkRecovery,
    stopsPlayback,
    type OnlineFailure,
} from '@/services/onlineMusic/failure/onlineFailureCase';
import { noteExplicitPauseIntent } from '@/services/playbackFade';
import { getPlaybackSongKey } from '@/utils/appPlaybackGuards';
import type { SongResult } from '@/types';

// test/unit/playback/handleNavidromeMediaFailure.test.ts

const navidromeSong: SongResult = {
    id: 'navidrome:nd-1',
    name: 'Navidrome Track',
    artists: [{ id: 'a1', name: 'Artist' }],
    album: { id: 'al1', name: 'Album' },
    durationMs: 240_000,
    isNavidrome: true,
    navidromeData: {
        id: 'nd-1',
        streamUrl: 'https://navidrome.example/rest/stream?id=nd-1',
        albumId: 'al1',
        artistId: 'a1',
        path: 'album/track.flac',
        suffix: 'flac',
    },
    sourceRef: { kind: 'navidrome', mediaId: 'nd-1' },
} as SongResult;

const otherNavidromeSong: SongResult = {
    ...navidromeSong,
    id: 'navidrome:nd-2',
    name: 'Other Navidrome Track',
    navidromeData: {
        ...(navidromeSong as any).navidromeData,
        id: 'nd-2',
    },
    sourceRef: { kind: 'navidrome', mediaId: 'nd-2' },
} as SongResult;

const songKey = getPlaybackSongKey(navidromeSong);

const audioWithError = (code: number | null, currentTime = 42) => ({
    error: code === null ? null : { code },
    currentTime,
}) as unknown as HTMLAudioElement;

const setup = (results: NonOnlineRecovery[] = []) => {
    const recover = vi.fn<(options: NonOnlineRecoveryOptions) => Promise<NonOnlineRecovery>>();
    for (const result of results) recover.mockResolvedValueOnce(result);
    const skip = vi.fn<(shown?: OnlineFailure, options?: PlaybackFailureSkipOptions) => void>();
    return { recover, skip };
};

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('handleNavidromeMediaFailure', () => {
    let start = 0;

    beforeEach(() => {
        resetNavidromeMediaFailureStateForTests();
        resetAndroidNetworkStateForTests();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        askForSong(navidromeSong);
        start = startOfAskedSong();
    });

    afterEach(() => {
        resetNavidromeMediaFailureStateForTests();
        resetAndroidNetworkStateForTests();
        vi.useRealTimers();
    });

    it('ignores MEDIA_ERR_ABORTED without attempting recovery or skipping', async () => {
        const deps = setup([]);
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(1, 30),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: deps.recover,
            skipAfterPlaybackFailure: deps.skip,
        });
        expect(deps.recover).not.toHaveBeenCalled();
        expect(deps.skip).not.toHaveBeenCalled();
    });

    it('skips immediate reload when definitely offline on MEDIA_ERR_NETWORK and pauses in place preserving breakpoint', async () => {
        recordAndroidNetworkState({ seq: 1, connected: false, transport: 'none', reason: 'lost' });
        expect(isNetworkDefinitelyOffline()).toBe(true);

        const deps = setup([]);
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 64.5),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: deps.recover,
            skipAfterPlaybackFailure: deps.skip,
        });

        expect(deps.recover).not.toHaveBeenCalled();
        expect(deps.skip).toHaveBeenCalledTimes(1);
        const [shown, options] = deps.skip.mock.calls[0];
        expect(shown).toEqual(expect.objectContaining({
            case: 'unreachable',
            operation: 'media',
        }));
        expect(shown?.providerId).toBeUndefined();
        expect(options).toEqual(expect.objectContaining({
            failedSongKey: songKey,
            failedStart: start,
            originatedFromMediaNetworkError: true,
            resumeTimeSec: 64.5,
            retry: expect.any(Function),
            failedAtMs: expect.any(Number),
            transportIntent: expect.any(Object),
        }));
        expect(shouldPauseForNetworkRecovery(shown, true, { originatedFromMediaNetworkError: options?.originatedFromMediaNetworkError })).toBe(true);
    });

    it('performs one immediate rebuild while online on MEDIA_ERR_NETWORK and prevents infinite reload loops on repeat failure', async () => {
        const deps = setup([{ recovered: true }]);

        // First network error while online triggers one immediate rebuild.
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 50),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: deps.recover,
            skipAfterPlaybackFailure: deps.skip,
            isOffline: () => false,
        });

        expect(deps.recover).toHaveBeenCalledTimes(1);
        expect(deps.recover).toHaveBeenCalledWith({
            song: navidromeSong,
            resumeAt: 50,
            autoplay: true,
        });
        expect(deps.skip).not.toHaveBeenCalled();

        // Immediate second failure at the same breakpoint for the same song/start must not loop.
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 50),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: deps.recover,
            skipAfterPlaybackFailure: deps.skip,
            isOffline: () => false,
        });

        expect(deps.recover).toHaveBeenCalledTimes(1);
        expect(deps.skip).toHaveBeenCalledTimes(1);
        expect(deps.skip).toHaveBeenCalledWith(
            expect.objectContaining({ case: 'unreachable', operation: 'media' }),
            expect.objectContaining({
                failedSongKey: songKey,
                failedStart: start,
                originatedFromMediaNetworkError: true,
                resumeTimeSec: 50,
            }),
        );
    });

    it('captures HLS fatal networkError resumeTimeSec even when audioElement.currentTime is 0', async () => {
        const deps = setup([{ recovered: false, reason: 'unknown' }]);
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
            isOffline: () => false,
        });

        expect(deps.recover).toHaveBeenCalledWith({
            song: navidromeSong,
            resumeAt: 94.5,
            autoplay: true,
        });
        expect(deps.skip).toHaveBeenCalledWith(
            expect.objectContaining({
                case: 'unreachable',
                operation: 'media',
                facts: expect.objectContaining({ code: 'fragLoadError' }),
            }),
            expect.objectContaining({
                originatedFromMediaNetworkError: true,
                resumeTimeSec: 94.5,
            }),
        );
    });

    it('maps navidrome-unconfigured to not-configured and navidrome-invalid-song to no-audio without hanging on network recovery', async () => {
        const unconfiguredDeps = setup([{ recovered: false, reason: 'navidrome-unconfigured' }]);
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 20),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: unconfiguredDeps.recover,
            skipAfterPlaybackFailure: unconfiguredDeps.skip,
            isOffline: () => false,
        });

        const [unconfiguredFailure, unconfiguredOptions] = unconfiguredDeps.skip.mock.calls[0];
        expect(unconfiguredFailure?.case).toBe('not-configured');
        expect(stopsPlayback(unconfiguredFailure!)).toBe(true);
        expect(shouldPauseForNetworkRecovery(unconfiguredFailure, true, { originatedFromMediaNetworkError: unconfiguredOptions?.originatedFromMediaNetworkError })).toBe(false);

        resetNavidromeMediaFailureStateForTests();
        const invalidDeps = setup([{ recovered: false, reason: 'navidrome-invalid-song' }]);
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 20),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: invalidDeps.recover,
            skipAfterPlaybackFailure: invalidDeps.skip,
            isOffline: () => false,
        });

        const [invalidFailure, invalidOptions] = invalidDeps.skip.mock.calls[0];
        expect(invalidFailure?.case).toBe('no-audio');
        expect(shouldPauseForNetworkRecovery(invalidFailure, true, { originatedFromMediaNetworkError: invalidOptions?.originatedFromMediaNetworkError })).toBe(false);
    });

    it('routes non-network decode errors and HLS 403 directly to skipAfterPlaybackFailure without immediate reload', async () => {
        const decodeDeps = setup([]);
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(3, 18),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: decodeDeps.recover,
            skipAfterPlaybackFailure: decodeDeps.skip,
            isOffline: () => false,
        });

        expect(decodeDeps.recover).not.toHaveBeenCalled();
        expect(decodeDeps.skip).toHaveBeenCalledWith(
            expect.objectContaining({ case: 'audio-unplayable', operation: 'media' }),
            expect.objectContaining({ originatedFromMediaNetworkError: false, resumeTimeSec: 18 }),
        );

        const hls403Deps = setup([]);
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
            recoverNonOnlinePlaybackSource: hls403Deps.recover,
            skipAfterPlaybackFailure: hls403Deps.skip,
            isOffline: () => false,
        });

        expect(hls403Deps.recover).not.toHaveBeenCalled();
        expect(hls403Deps.skip).toHaveBeenCalledWith(
            expect.objectContaining({ case: 'audio-unplayable', operation: 'media' }),
            expect.objectContaining({ originatedFromMediaNetworkError: false, resumeTimeSec: 15 }),
        );
    });

    it('preserves breakpoint across repeated retries and refreshes failedAtMs and transportIntent', async () => {
        const deps = setup([
            { recovered: false, reason: 'unknown' },
            { recovered: false, reason: 'unknown' },
            { recovered: true },
        ]);
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 77),
            song: navidromeSong,
            autoplay: false,
            recoverNonOnlinePlaybackSource: deps.recover,
            skipAfterPlaybackFailure: deps.skip,
            isOffline: () => false,
        });

        const retry = deps.skip.mock.calls[0][1]!.retry!;
        retry();
        await flush();

        expect(deps.recover).toHaveBeenNthCalledWith(2, {
            song: navidromeSong,
            resumeAt: 77,
            autoplay: true,
        });
        expect(deps.skip).toHaveBeenCalledTimes(2);
        expect(deps.skip.mock.calls[1][1]?.resumeTimeSec).toBe(77);

        // Next retry succeeds and stays quiet.
        deps.skip.mock.calls[1][1]!.retry!();
        await flush();
        expect(deps.recover).toHaveBeenNthCalledWith(3, {
            song: navidromeSong,
            resumeAt: 77,
            autoplay: true,
        });
        expect(deps.skip).toHaveBeenCalledTimes(2);
    });

    it('integrates with createNetworkResumeController for offline auto-resume, generation dedup, 3s race buffer, and manual cancel', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:10.000Z'));

        const controller = createNetworkResumeController({
            getAskedSongKey: () => askedSongKeyRef.current,
            getStartOfAskedSong: () => startOfAskedSong(),
            onBeforeResume: () => undefined,
        });

        // 1. Offline MEDIA_ERR_NETWORK registers pending recovery and activates native pending flag.
        recordAndroidNetworkState({ seq: 1, connected: false, transport: 'none', reason: 'lost' });
        const offlineDeps = setup([{ recovered: true }]);
        offlineDeps.skip.mockImplementation((shown, options) => {
            if (shouldPauseForNetworkRecovery(shown, isNetworkDefinitelyOffline(), {
                originatedFromMediaNetworkError: options?.originatedFromMediaNetworkError,
            })) {
                controller.registerPending({
                    songKey: options?.failedSongKey ?? null,
                    failedStart: options?.failedStart ?? startOfAskedSong(),
                    transportIntent: options!.transportIntent!,
                    resume: options!.retry!,
                    failedAtMs: options?.failedAtMs,
                });
            }
        });

        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 88),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: offlineDeps.recover,
            skipAfterPlaybackFailure: offlineDeps.skip,
        });

        expect(isPendingNetworkRecoveryActive()).toBe(true);
        expect(controller.hasPending()).toBe(true);

        // Network returns -> triggers recovery once with preserved breakpoint; duplicate event for same generation is ignored.
        recordAndroidNetworkState({ seq: 2, connected: true, transport: 'cellular', reason: 'available' });
        controller.handleNetworkRecovery();
        controller.handleNetworkRecovery();
        expect(isPendingNetworkRecoveryActive()).toBe(false);
        expect(offlineDeps.recover).toHaveBeenCalledTimes(1);
        expect(offlineDeps.recover).toHaveBeenCalledWith({
            song: navidromeSong,
            resumeAt: 88,
            autoplay: true,
        });

        // 2. 3s network transition race window buffers auto-resume for a new network generation.
        resetNavidromeMediaFailureStateForTests();
        vi.advanceTimersByTime(1_000);
        recordAndroidNetworkState({ seq: 3, connected: true, transport: 'wifi', reason: 'capabilities' });
        vi.advanceTimersByTime(RECENT_NETWORK_TRANSITION_WINDOW_MS - 500);

        const raceDeps = setup([{ recovered: false, reason: 'unknown' }, { recovered: true }]);
        raceDeps.skip.mockImplementation((shown, options) => {
            if (shouldPauseForNetworkRecovery(shown, isNetworkDefinitelyOffline(), {
                originatedFromMediaNetworkError: options?.originatedFromMediaNetworkError,
            })) {
                controller.registerPending({
                    songKey: options?.failedSongKey ?? null,
                    failedStart: options?.failedStart ?? startOfAskedSong(),
                    transportIntent: options!.transportIntent!,
                    resume: options!.retry!,
                    failedAtMs: options?.failedAtMs,
                });
            }
        });

        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 102),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: raceDeps.recover,
            skipAfterPlaybackFailure: raceDeps.skip,
        });

        expect(isPendingNetworkRecoveryActive()).toBe(true);
        vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
        expect(raceDeps.recover).toHaveBeenCalledTimes(2);
        expect(raceDeps.recover).toHaveBeenNthCalledWith(2, {
            song: navidromeSong,
            resumeAt: 102,
            autoplay: true,
        });

        // 3. Manual pause invalidates pending recovery so later network recovery does not hijack playback.
        resetNavidromeMediaFailureStateForTests();
        recordAndroidNetworkState({ seq: 4, connected: false, transport: 'none', reason: 'lost' });
        const cancelDeps = setup([{ recovered: true }]);
        cancelDeps.skip.mockImplementation((shown, options) => {
            if (shouldPauseForNetworkRecovery(shown, isNetworkDefinitelyOffline(), {
                originatedFromMediaNetworkError: options?.originatedFromMediaNetworkError,
            })) {
                controller.registerPending({
                    songKey: options?.failedSongKey ?? null,
                    failedStart: options?.failedStart ?? startOfAskedSong(),
                    transportIntent: options!.transportIntent!,
                    resume: options!.retry!,
                    failedAtMs: options?.failedAtMs,
                });
            }
        });

        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 120),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: cancelDeps.recover,
            skipAfterPlaybackFailure: cancelDeps.skip,
        });

        noteExplicitPauseIntent();
        recordAndroidNetworkState({ seq: 5, connected: true, transport: 'wifi', reason: 'available' });
        controller.handleNetworkRecovery();
        expect(isPendingNetworkRecoveryActive()).toBe(false);
        expect(cancelDeps.recover).not.toHaveBeenCalled();

        // 4. Switching tracks invalidates pending recovery.
        resetNavidromeMediaFailureStateForTests();
        recordAndroidNetworkState({ seq: 6, connected: false, transport: 'none', reason: 'lost' });
        await handleNavidromeMediaFailure({
            audioElement: audioWithError(2, 125),
            song: navidromeSong,
            autoplay: true,
            recoverNonOnlinePlaybackSource: cancelDeps.recover,
            skipAfterPlaybackFailure: cancelDeps.skip,
        });
        askForSong(otherNavidromeSong);
        recordAndroidNetworkState({ seq: 7, connected: true, transport: 'wifi', reason: 'available' });
        controller.handleNetworkRecovery();
        expect(isPendingNetworkRecoveryActive()).toBe(false);
        expect(cancelDeps.recover).not.toHaveBeenCalled();
    });
});
