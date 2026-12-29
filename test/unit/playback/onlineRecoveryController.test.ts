import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadAudioSourceMock = vi.hoisted(() => vi.fn());
const setAudioSrcMock = vi.hoisted(() => vi.fn());
const setPlayQueueMock = vi.hoisted(() => vi.fn());
const playbackState = vi.hoisted(() => ({ playQueue: [] as unknown[] }));
const getLocalSongMock = vi.hoisted(() => vi.fn());
const loadLocalSongAudioMock = vi.hoisted(() => vi.fn());
const getNavidromeConfigMock = vi.hoisted(() => vi.fn());
const loadNavidromeSongAudioMock = vi.hoisted(() => vi.fn());

vi.mock('@/services/onlinePlayback', () => ({
    loadOnlineSongAudioSource: loadAudioSourceMock,
    applyOnlineAudioSourceMetadata: (song: unknown, replayGain?: unknown) => (replayGain ? { ...(song as object), replayGain } : song),
}));
vi.mock('@/services/db', () => ({
    getLocalSong: getLocalSongMock,
}));
vi.mock('@/services/navidromeService', () => ({
    getNavidromeConfig: getNavidromeConfigMock,
    navidromeApi: { getStreamUrl: vi.fn(), getSong: vi.fn() },
}));
vi.mock('@/components/app/playback/source/songAudioSource', async importOriginal => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        loadLocalSongAudio: loadLocalSongAudioMock,
        loadNavidromeSongAudio: loadNavidromeSongAudioMock,
    };
});
vi.mock('@/stores/usePlaybackStore', () => ({
    usePlaybackStore: { getState: () => playbackState },
    setAudioSrc: setAudioSrcMock,
    reloadAudioSrc: setAudioSrcMock,
    setCurrentSong: vi.fn(),
    setPlayQueue: setPlayQueueMock,
}));

import {
    createOnlineRecoveryController,
    getOnlineRecoveryKey,
    type OnlineRecovery,
} from '@/components/app/playback/restore/createOnlineRecoveryController';
import { createNonOnlineRecoveryController } from '@/components/app/playback/restore/createNonOnlineRecoveryController';
import { onlineFailureOf } from '@/services/onlineMusic/failure/onlineFailureCase';
import { askForSong } from '@/components/app/playback/currentSong';
import type { SongResult } from '@/types';

// test/unit/playback/onlineRecoveryController.test.ts

const song: SongResult = {
    id: 'qq-song',
    name: 'Song',
    artists: [],
    album: { id: 'album', name: 'Album' },
    durationMs: 1000,
    qqMid: '004Th6td4LaoZs',
    sourceRef: { kind: 'online', providerId: 'qq', mediaId: '004Th6td4LaoZs' },
};

const otherSong: SongResult = {
    id: 'qq-other',
    name: 'Other',
    artists: [],
    album: { id: 'album', name: 'Album' },
    durationMs: 1000,
    qqMid: '000OtherSongMid',
    sourceRef: { kind: 'online', providerId: 'qq', mediaId: '000OtherSongMid' },
};

const ref = <T,>(value: T) => ({ current: value });

// QQ mints a fresh vkey/guid per request, so consecutive refreshes of one file differ only in query.
const streamUrl = (vkey: string) =>
    `http://isure.stream.qqmusic.qq.com/M800004Th6td4LaoZs004Th6td4LaoZs.mp3?guid=${vkey}&vkey=${vkey}&uin=1&fromtag=8`;

const createController = (audioSrc: string, {
    currentSong = song,
    recoveryRef = ref(new Map<string, Promise<OnlineRecovery>>()),
    blobUrlRef = ref<string | null>(null),
}: {
    currentSong?: SongResult;
    recoveryRef?: { current: Map<string, Promise<OnlineRecovery>> };
    blobUrlRef?: { current: string | null };
} = {}) => {
    const lastAudioRecoverySourceRef = ref<string | null>(null);
    const audioRef = ref<HTMLAudioElement | null>({ currentTime: 0, currentSrc: audioSrc } as HTMLAudioElement);
    const shouldAutoPlayRef = ref(false);
    const pendingResumeTimeRef = ref<number | null>(null);
    const persistLastPlaybackCache = vi.fn(async () => undefined);

    // The recovery works for the song the player was last asked for.
    askForSong(currentSong);
    const controller = createOnlineRecoveryController({
        audioQuality: 'high',
        currentSong,
        audioSrc,
        audioRef,
        blobUrlRef,
        shouldAutoPlayRef,
        pendingResumeTimeRef,
        onlinePlaybackRecoveryRef: recoveryRef,
        lastAudioRecoverySourceRef,
        currentOnlineAudioUrlFetchedAtRef: ref<number | null>(null),
        persistLastPlaybackCache,
        onlineAudioUrlTtlMs: 60_000,
        onlineAudioUrlRefreshBufferMs: 5_000,
    });

    return {
        controller, lastAudioRecoverySourceRef, shouldAutoPlayRef, recoveryRef,
        blobUrlRef, pendingResumeTimeRef, persistLastPlaybackCache,
    };
};

type LoaderResult = { kind: 'ok'; audioSrc: string; blobUrl?: string; replayGain?: unknown } | { kind: 'unavailable'; failure: unknown };
// What the loader answers where the platform could not be reached.
const unreachable = () => onlineFailureOf({ operation: 'audio', providerId: 'qq' }, { detail: { case: 'unreachable' } });
const pendingLoad = () => {
    let finish!: (result: LoaderResult) => void;
    const promise = new Promise<LoaderResult>(resolve => { finish = resolve; });
    return { promise, finish };
};

describe('online playback recovery bounds', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        loadAudioSourceMock.mockReset();
    });

    it('keys retries on the media path so a re-minted stream token cannot restart the loop', () => {
        expect(getOnlineRecoveryKey(streamUrl('one'))).toBe(getOnlineRecoveryKey(streamUrl('two')));
        expect(getOnlineRecoveryKey(streamUrl('one')))
            .toBe('http://isure.stream.qqmusic.qq.com/M800004Th6td4LaoZs004Th6td4LaoZs.mp3');
        // YouTube Music 的地址每次请求都换一把 key（音源模组的 _media 地址，key 在 once 里）：同一首歌必须落在同一个重试 key 上。
        expect(getOnlineRecoveryKey('folia-mod://ytm/_media/audio/m9SMT5ipbxk/high?once=one'))
            .toBe(getOnlineRecoveryKey('folia-mod://ytm/_media/audio/m9SMT5ipbxk/high?once=two'));
        expect(getOnlineRecoveryKey('folia-mod://ytm/_media/audio/m9SMT5ipbxk/high?once=one'))
            .not.toBe(getOnlineRecoveryKey('folia-mod://ytm/_media/audio/ZRtdQ81jPUQ/high?once=one'));
        // 音源模组每次请求都新签的 _media 地址把一次性的 key 放在 once 里：同一个文件落在同一个重试 key 上，别的参数照旧算数。
        expect(getOnlineRecoveryKey('folia-mod://x/_media/audio/a/high?once=one'))
            .toBe(getOnlineRecoveryKey('folia-mod://x/_media/audio/a/high?once=two'));
        expect(getOnlineRecoveryKey('folia-mod://x/_media/audio/a/high?once=one'))
            .not.toBe(getOnlineRecoveryKey('folia-mod://x/_media/audio/b/high?once=one'));
        expect(getOnlineRecoveryKey('folia-mod://x/_media/stream?guid=1'))
            .not.toBe(getOnlineRecoveryKey('folia-mod://x/_media/stream?guid=2'));
        expect(getOnlineRecoveryKey('blob:folia/abc')).toBe('blob:folia/abc');
        expect(getOnlineRecoveryKey(null)).toBeNull();
    });

    it('refuses a second recovery for the same media file after the refreshed URL also fails', async () => {
        const firstUrl = streamUrl('one');
        const { controller } = createController(firstUrl);
        loadAudioSourceMock.mockResolvedValue({ kind: 'ok', audioSrc: streamUrl('two') });

        await expect(controller.recoverOnlinePlaybackSource({ failedSrc: firstUrl, autoplay: true }))
            .resolves.toEqual({ recovered: true });
        // The refreshed URL fails too. Before this guard the differing vkey made it look brand new,
        // so the error -> refresh -> error cycle never reached skipAfterPlaybackFailure().
        await expect(controller.recoverOnlinePlaybackSource({ failedSrc: streamUrl('two'), autoplay: true }))
            .resolves.toEqual({ recovered: false });
        expect(loadAudioSourceMock).toHaveBeenCalledTimes(1);
    });

    it('lets a forced (manual) retry bypass the per-file guard', async () => {
        const firstUrl = streamUrl('one');
        const { controller } = createController(firstUrl);
        loadAudioSourceMock.mockResolvedValue({ kind: 'ok', audioSrc: streamUrl('two') });

        await controller.recoverOnlinePlaybackSource({ failedSrc: firstUrl, autoplay: true });
        await expect(controller.recoverOnlinePlaybackSource({ failedSrc: streamUrl('two'), autoplay: true, force: true }))
            .resolves.toEqual({ recovered: true });
        expect(loadAudioSourceMock).toHaveBeenCalledTimes(2);
    });

    it('allows a refresh again once the source actually played', async () => {
        const firstUrl = streamUrl('one');
        const { controller, lastAudioRecoverySourceRef } = createController(firstUrl);
        loadAudioSourceMock.mockResolvedValue({ kind: 'ok', audioSrc: streamUrl('two') });

        await controller.recoverOnlinePlaybackSource({ failedSrc: firstUrl, autoplay: true });
        // Stands in for the audio element's `playing` event clearing the guard.
        lastAudioRecoverySourceRef.current = null;

        await expect(controller.recoverOnlinePlaybackSource({ failedSrc: streamUrl('two'), autoplay: true }))
            .resolves.toEqual({ recovered: true });
        expect(loadAudioSourceMock).toHaveBeenCalledTimes(2);
    });

    it('commits a refreshed source without autoplay after pause during its fetch', async () => {
        const { controller, shouldAutoPlayRef } = createController(streamUrl('one'));
        const load = pendingLoad();
        loadAudioSourceMock.mockImplementation(() => load.promise);
        let wantsPlayback = true;
        const recovery = controller.recoverOnlinePlaybackSource({
            autoplay: true, shouldAutoplay: () => wantsPlayback,
        });
        wantsPlayback = false;
        load.finish({ kind: 'ok', audioSrc: streamUrl('two') });
        await expect(recovery).resolves.toEqual({ recovered: true });
        expect(setAudioSrcMock).toHaveBeenCalledWith(streamUrl('two'));
        expect(shouldAutoPlayRef.current).toBe(false);
    });

    it('honors a later resume before the pending refresh commits', async () => {
        const { controller, shouldAutoPlayRef } = createController(streamUrl('one'));
        const load = pendingLoad();
        loadAudioSourceMock.mockImplementation(() => load.promise);
        let wantsPlayback = true;
        const recovery = controller.recoverOnlinePlaybackSource({
            autoplay: true, shouldAutoplay: () => wantsPlayback,
        });
        wantsPlayback = false;
        wantsPlayback = true;
        load.finish({ kind: 'ok', audioSrc: streamUrl('two') });
        await expect(recovery).resolves.toEqual({ recovered: true });
        expect(setAudioSrcMock).toHaveBeenCalledWith(streamUrl('two'));
        expect(shouldAutoPlayRef.current).toBe(true);
    });
});

describe('online playback recovery results', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        loadAudioSourceMock.mockReset();
    });

    it('asks the loader for a refresh and passes bypassMediaCache through', async () => {
        const { controller } = createController('blob:folia/cached');
        loadAudioSourceMock.mockResolvedValue({ kind: 'ok', audioSrc: streamUrl('two') });

        await controller.recoverOnlinePlaybackSource({ failedSrc: 'blob:folia/cached', autoplay: true, bypassMediaCache: true });
        expect(loadAudioSourceMock).toHaveBeenCalledWith(song, 'high', null, { bypassMediaCache: true });
    });

    it('hands on a loader failure as it was, touching neither queue nor cache', async () => {
        const { controller, persistLastPlaybackCache } = createController(streamUrl('one'));
        const failure = onlineFailureOf({ operation: 'audio', providerId: 'qq' }, { detail: { case: 'sign-in-needed' } });
        loadAudioSourceMock.mockResolvedValue({ kind: 'unavailable', failure });

        const result = await controller.recoverOnlinePlaybackSource({ failedSrc: streamUrl('one'), autoplay: true });
        expect(result).toEqual({ recovered: false, failure });
        expect(setAudioSrcMock).not.toHaveBeenCalled();
        expect(setPlayQueueMock).not.toHaveBeenCalled();
        expect(persistLastPlaybackCache).not.toHaveBeenCalled();
    });

    // The loader answers a failure instead of throwing (onlinePlayback.ts): a throw is not a platform's, so nothing says more.
    it('sorts a thrown loader error instead of reporting a bare failure', async () => {
        const { controller } = createController(streamUrl('one'));
        loadAudioSourceMock.mockRejectedValue(new TypeError('Failed to fetch'));
        vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const result = await controller.recoverOnlinePlaybackSource({ failedSrc: streamUrl('one'), autoplay: true });
        expect(result).toMatchObject({ recovered: false, failure: { case: 'unknown', operation: 'audio', providerId: 'qq' } });
        expect(setPlayQueueMock).not.toHaveBeenCalled();
    });

    it('reports stale when the song changes while the refresh is in flight', async () => {
        const { controller } = createController(streamUrl('one'));
        const load = pendingLoad();
        loadAudioSourceMock.mockImplementation(() => load.promise);

        const recovery = controller.recoverOnlinePlaybackSource({ failedSrc: streamUrl('one'), autoplay: true });
        askForSong(otherSong);
        load.finish({ kind: 'ok', audioSrc: streamUrl('two') });

        await expect(recovery).resolves.toEqual({ recovered: false, stale: true });
        expect(setAudioSrcMock).not.toHaveBeenCalled();
    });

    // 同一首歌重新点播落地：key 不变、代次变了。旧刷新的结果不能暂停新播放，也不能把它的音源和进度换回出错时的样子。
    it.each([
        ['fails', { kind: 'unavailable', failure: unreachable() }],
        ['succeeds', { kind: 'ok', audioSrc: 'blob:folia/old-refresh', blobUrl: 'blob:folia/old-refresh' }],
    ] as const)('reports stale when the same song is played again while its refresh %s', async (_outcome, loaded) => {
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        const { controller, blobUrlRef, pendingResumeTimeRef } = createController(streamUrl('one'), {
            blobUrlRef: ref<string | null>('blob:folia/replay'),
        });
        const load = pendingLoad();
        loadAudioSourceMock.mockImplementation(() => load.promise);

        const recovery = controller.recoverOnlinePlaybackSource({ failedSrc: streamUrl('one'), resumeAt: 95, autoplay: true });
        askForSong(song); // playSong asked for the same song again
        load.finish(loaded);

        await expect(recovery).resolves.toEqual({ recovered: false, stale: true });
        expect(setAudioSrcMock).not.toHaveBeenCalled();
        expect(pendingResumeTimeRef.current).toBeNull();
        expect(blobUrlRef.current).toBe('blob:folia/replay');
        expect(revoke).not.toHaveBeenCalledWith('blob:folia/replay');
        if (loaded.kind === 'ok') expect(revoke).toHaveBeenCalledWith('blob:folia/old-refresh');
        revoke.mockRestore();
    });

    it('starts a replay its own refresh instead of joining the one left from the earlier playback', async () => {
        const { controller, recoveryRef } = createController(streamUrl('one'));
        const oldLoad = pendingLoad();
        const newLoad = pendingLoad();
        loadAudioSourceMock.mockImplementationOnce(() => oldLoad.promise).mockImplementationOnce(() => newLoad.promise);

        const oldRecovery = controller.recoverOnlinePlaybackSource({ autoplay: true, force: true });
        askForSong(song);
        const newRecovery = controller.recoverOnlinePlaybackSource({ autoplay: true, force: true });
        expect(loadAudioSourceMock).toHaveBeenCalledTimes(2);

        // The old task settles first; its cleanup must leave the replay's in-flight entry alone.
        oldLoad.finish({ kind: 'unavailable', failure: unreachable() });
        await expect(oldRecovery).resolves.toEqual({ recovered: false, stale: true });
        expect(recoveryRef.current.size).toBe(1);
        const joined = controller.recoverOnlinePlaybackSource({ autoplay: true, force: true });
        expect(loadAudioSourceMock).toHaveBeenCalledTimes(2);

        newLoad.finish({ kind: 'ok', audioSrc: streamUrl('two') });
        await expect(newRecovery).resolves.toEqual({ recovered: true });
        await expect(joined).resolves.toEqual({ recovered: true });
        expect(setAudioSrcMock).toHaveBeenCalledWith(streamUrl('two'));
        expect(recoveryRef.current.size).toBe(0);
    });

    it('gives a second song its own recovery while the first one is still in flight', async () => {
        const recoveryRef = ref(new Map<string, Promise<OnlineRecovery>>());
        const first = createController(streamUrl('one'), { recoveryRef });
        const firstLoad = pendingLoad();
        loadAudioSourceMock.mockImplementationOnce(() => firstLoad.promise);
        const firstRecovery = first.controller.recoverOnlinePlaybackSource({ failedSrc: streamUrl('one'), autoplay: true });

        // The listener moves on (the helper asks for the new song); App rebuilds the controller for it over the same refs.
        const second = createController('https://cdn.example/other.mp3', { currentSong: otherSong, recoveryRef });
        loadAudioSourceMock.mockResolvedValueOnce({ kind: 'ok', audioSrc: 'https://cdn.example/other-fresh.mp3' });
        const secondRecovery = second.controller.recoverOnlinePlaybackSource({ failedSrc: 'https://cdn.example/other.mp3', autoplay: true });

        await expect(secondRecovery).resolves.toEqual({ recovered: true });
        firstLoad.finish({ kind: 'ok', audioSrc: streamUrl('two') });
        await expect(firstRecovery).resolves.toEqual({ recovered: false, stale: true });

        expect(loadAudioSourceMock).toHaveBeenCalledTimes(2);
        expect(setAudioSrcMock).toHaveBeenCalledTimes(1);
        expect(setAudioSrcMock).toHaveBeenCalledWith('https://cdn.example/other-fresh.mp3');
        expect(recoveryRef.current.size).toBe(0);
    });

    it('shares one in-flight recovery between callers for the same song', async () => {
        const { controller } = createController(streamUrl('one'));
        const load = pendingLoad();
        loadAudioSourceMock.mockImplementation(() => load.promise);

        const first = controller.recoverOnlinePlaybackSource({ autoplay: true, force: true });
        const second = controller.recoverOnlinePlaybackSource({ autoplay: true, force: true });
        load.finish({ kind: 'ok', audioSrc: streamUrl('two') });

        await expect(first).resolves.toEqual({ recovered: true });
        await expect(second).resolves.toEqual({ recovered: true });
        expect(loadAudioSourceMock).toHaveBeenCalledTimes(1);
    });

    it('commits a refreshed ReplayGain into the queue as it is now, not as it was at creation', async () => {
        const { controller, persistLastPlaybackCache } = createController(streamUrl('one'));
        // The queue was edited after the controller was built (it captured [song]).
        const editedQueue = [otherSong, song];
        playbackState.playQueue = editedQueue;
        const replayGain = { trackGain: -6 };
        loadAudioSourceMock.mockResolvedValue({ kind: 'ok', audioSrc: streamUrl('two'), replayGain });

        await expect(controller.recoverOnlinePlaybackSource({ failedSrc: streamUrl('one'), autoplay: true, force: true }))
            .resolves.toEqual({ recovered: true });
        const expectedQueue = [otherSong, { ...song, replayGain }];
        expect(setPlayQueueMock).toHaveBeenCalledWith(expectedQueue);
        expect(persistLastPlaybackCache).toHaveBeenCalledWith({ ...song, replayGain }, expectedQueue);
    });

    // Only the entry is refreshed: a song the queue no longer holds (removed by the user, or a mod replaced
    // the queue whole) is not put back in front of it.
    it('writes no queue when the song is no longer in it, and saves the queue as it is now', async () => {
        const { controller, persistLastPlaybackCache } = createController(streamUrl('one'));
        const editedQueue = [otherSong];
        playbackState.playQueue = editedQueue;
        const replayGain = { trackGain: -6 };
        loadAudioSourceMock.mockResolvedValue({ kind: 'ok', audioSrc: streamUrl('two'), replayGain });

        await expect(controller.recoverOnlinePlaybackSource({ failedSrc: streamUrl('one'), autoplay: true, force: true }))
            .resolves.toEqual({ recovered: true });
        expect(setPlayQueueMock).not.toHaveBeenCalled();
        expect(persistLastPlaybackCache).toHaveBeenCalledWith({ ...song, replayGain }, editedQueue);
    });

    it('does not attempt a recovery for a non-online song', async () => {
        const localSong = { ...song, id: 'local-1', sourceRef: undefined, isLocal: true, localRef: { songId: 'local-1' } } as unknown as SongResult;
        const { controller } = createController('blob:folia/local', { currentSong: localSong });

        await expect(controller.recoverOnlinePlaybackSource({ autoplay: true })).resolves.toEqual({ recovered: false });
        expect(loadAudioSourceMock).not.toHaveBeenCalled();
    });

    // The media error alone says only that the file did not play; the address asked for anew says why.
    it('hands on why a new address could not be had, and nothing where none was asked for', async () => {
        const firstUrl = streamUrl('one');
        const { controller } = createController(firstUrl);
        const failure = onlineFailureOf({ operation: 'audio', providerId: 'qq' }, { detail: { case: 'local-service-stopped' } });
        loadAudioSourceMock.mockResolvedValue({ kind: 'unavailable', failure });

        await expect(controller.recoverOnlinePlaybackSource({ failedSrc: firstUrl, autoplay: true }))
            .resolves.toEqual({ recovered: false, failure });
        await expect(controller.recoverOnlinePlaybackSource({ failedSrc: streamUrl('two'), autoplay: true }))
            .resolves.toEqual({ recovered: false });
    });

    it('avoids recovery key collisions across proxied tracks, local ports, and query parameters while still deduplicating same-track token refreshes', () => {
        const trackA1 = `https://localhost/__folia_source_media?url=${encodeURIComponent('https://cf-hls-media.sndcdn.com/media/1001/playlist.m3u8?Policy=one&Signature=sig1')}`;
        const trackA2 = `https://localhost/__folia_source_media?url=${encodeURIComponent('https://cf-hls-media.sndcdn.com/media/1001/playlist.m3u8?Policy=two&Signature=sig2')}`;
        const trackB1 = `https://localhost/__folia_source_media?url=${encodeURIComponent('https://cf-hls-media.sndcdn.com/media/2002/playlist.m3u8?Policy=one&Signature=sig1')}`;

        // Same proxied track with rotated upstream query tokens maps to the exact same key.
        expect(getOnlineRecoveryKey(trackA1)).toBe(getOnlineRecoveryKey(trackA2));
        // Distinct proxied tracks behind the same /__folia_source_media endpoint never collide.
        expect(getOnlineRecoveryKey(trackA1)).not.toBe(getOnlineRecoveryKey(trackB1));

        // Relative same-origin proxy URLs behave consistently with token stripping and track separation.
        const relA1 = `/__folia_source_media?url=${encodeURIComponent('https://t4.bcbits.com/stream/hashA/mp3-128/111?p=0&ts=100&t=tok1')}`;
        const relA2 = `/__folia_source_media?url=${encodeURIComponent('https://t4.bcbits.com/stream/hashA/mp3-128/111?p=0&ts=200&t=tok2')}`;
        const relB1 = `/__folia_source_media?url=${encodeURIComponent('https://t4.bcbits.com/stream/hashB/mp3-128/222?p=0&ts=100&t=tok1')}`;
        expect(getOnlineRecoveryKey(relA1)).toBe(getOnlineRecoveryKey(relA2));
        expect(getOnlineRecoveryKey(relA1)).not.toBe(getOnlineRecoveryKey(relB1));

        // Distinct local proxy ports and identifying query params never collide; ephemeral proxy tokens and param ordering normalize cleanly.
        expect(getOnlineRecoveryKey('http://127.0.0.1:41001/proxy?id=101&quality=lossless&token=aaa'))
            .toBe(getOnlineRecoveryKey('http://127.0.0.1:41001/proxy?quality=lossless&id=101&token=bbb'));
        expect(getOnlineRecoveryKey('http://127.0.0.1:41001/proxy?id=101&token=aaa'))
            .not.toBe(getOnlineRecoveryKey('http://127.0.0.1:41001/proxy?id=102&token=aaa'));
        expect(getOnlineRecoveryKey('http://127.0.0.1:41001/proxy?id=101&token=aaa'))
            .not.toBe(getOnlineRecoveryKey('http://127.0.0.1:41002/proxy?id=101&token=aaa'));
    });

    it('recovers distinct tracks sharing a local proxy endpoint without cross-skipping while keeping same-track retries bounded', async () => {
        const sharedLastRecoveryRef = ref<string | null>(null);
        const recoveryRef = ref(new Map<string, Promise<OnlineRecovery>>());

        const makeController = (targetSong: SongResult, src: string) => {
            const audioRef = ref<HTMLAudioElement | null>({ currentTime: 0, currentSrc: src } as HTMLAudioElement);
            askForSong(targetSong);
            return createOnlineRecoveryController({
                audioQuality: 'high',
                currentSong: targetSong,
                audioSrc: src,
                audioRef,
                blobUrlRef: ref<string | null>(null),
                shouldAutoPlayRef: ref(false),
                pendingResumeTimeRef: ref<number | null>(null),
                onlinePlaybackRecoveryRef: recoveryRef,
                lastAudioRecoverySourceRef: sharedLastRecoveryRef,
                currentOnlineAudioUrlFetchedAtRef: ref<number | null>(null),
                persistLastPlaybackCache: vi.fn(async () => undefined),
                onlineAudioUrlTtlMs: 60_000,
                onlineAudioUrlRefreshBufferMs: 5_000,
            });
        };

        const songAProxy1 = `https://localhost/__folia_source_media?url=${encodeURIComponent('https://cf-hls-media.sndcdn.com/media/1001/playlist.m3u8?Policy=one')}`;
        const songAProxy2 = `https://localhost/__folia_source_media?url=${encodeURIComponent('https://cf-hls-media.sndcdn.com/media/1001/playlist.m3u8?Policy=two')}`;
        const songBProxy1 = `https://localhost/__folia_source_media?url=${encodeURIComponent('https://cf-hls-media.sndcdn.com/media/2002/playlist.m3u8?Policy=one')}`;

        // Song A recovers once, then a second failure on Song A's refreshed proxy URL is deduplicated.
        const controllerA = makeController(song, songAProxy1);
        loadAudioSourceMock.mockResolvedValueOnce({ kind: 'ok', audioSrc: songAProxy2 });
        await expect(controllerA.recoverOnlinePlaybackSource({ failedSrc: songAProxy1, autoplay: true }))
            .resolves.toEqual({ recovered: true });
        await expect(controllerA.recoverOnlinePlaybackSource({ failedSrc: songAProxy2, autoplay: true }))
            .resolves.toEqual({ recovered: false });
        expect(loadAudioSourceMock).toHaveBeenCalledTimes(1);

        // Song B fails on the same proxy origin+path (without clearing sharedLastRecoveryRef): must still recover!
        const controllerB = makeController(otherSong, songBProxy1);
        loadAudioSourceMock.mockResolvedValueOnce({ kind: 'ok', audioSrc: 'https://cdn.example/song-b-fresh.mp3' });
        await expect(controllerB.recoverOnlinePlaybackSource({ failedSrc: songBProxy1, autoplay: true }))
            .resolves.toEqual({ recovered: true });
        expect(loadAudioSourceMock).toHaveBeenCalledTimes(2);
    });

    it('invokes reloadAudioSrc even when upstream returns the exact same URL so downstream decks reload deterministically', async () => {
        const sameUrl = 'https://cdn.example/static-track.mp3';
        const { controller } = createController(sameUrl);
        loadAudioSourceMock.mockResolvedValueOnce({ kind: 'ok', audioSrc: sameUrl });

        await expect(controller.recoverOnlinePlaybackSource({ failedSrc: sameUrl, autoplay: true }))
            .resolves.toEqual({ recovered: true });
        expect(setAudioSrcMock).toHaveBeenCalledWith(sameUrl);

        // Second non-forced failure on the exact same URL hits dedup and returns recovered: false.
        await expect(controller.recoverOnlinePlaybackSource({ failedSrc: sameUrl, autoplay: true }))
            .resolves.toEqual({ recovered: false });
        expect(loadAudioSourceMock).toHaveBeenCalledTimes(1);
    });

    it('returns operation audio unreachable after bounded retries exhaust, and bare recovered:false on re-entry guard', async () => {
        const firstUrl = streamUrl('one');
        const sleepCalls: number[] = [];
        askForSong(song);
        const controller = createOnlineRecoveryController({
            audioQuality: 'high',
            currentSong: song,
            audioSrc: firstUrl,
            audioRef: ref<HTMLAudioElement | null>({ currentTime: 25, currentSrc: firstUrl } as HTMLAudioElement),
            blobUrlRef: ref<string | null>(null),
            shouldAutoPlayRef: ref(false),
            pendingResumeTimeRef: ref<number | null>(null),
            onlinePlaybackRecoveryRef: ref(new Map<string, Promise<OnlineRecovery>>()),
            lastAudioRecoverySourceRef: ref<string | null>(null),
            currentOnlineAudioUrlFetchedAtRef: ref<number | null>(null),
            persistLastPlaybackCache: vi.fn(async () => undefined),
            onlineAudioUrlTtlMs: 60_000,
            onlineAudioUrlRefreshBufferMs: 5_000,
            autoRetryDelaysMs: [800, 1600],
            retrySleep: async ms => {
                sleepCalls.push(ms);
            },
        });
        loadAudioSourceMock.mockResolvedValue({ kind: 'unavailable', failure: unreachable() });

        const exhausted = await controller.recoverOnlinePlaybackSource({ failedSrc: firstUrl, autoplay: true });
        expect(exhausted).toEqual({ recovered: false, failure: unreachable() });
        expect(sleepCalls).toEqual([800, 1600]);
        expect(loadAudioSourceMock).toHaveBeenCalledTimes(3);

        // Re-entry on the same media path hits the guard and returns without a failure object.
        const guarded = await controller.recoverOnlinePlaybackSource({ failedSrc: streamUrl('two'), autoplay: true });
        expect(guarded).toEqual({ recovered: false });
        expect(loadAudioSourceMock).toHaveBeenCalledTimes(3);
    });

    it('preserves an existing positive pendingResumeTimeRef when resumeAt is undefined or 0, and updates on positive resumeAt', async () => {
        const firstUrl = streamUrl('one');
        const { controller, pendingResumeTimeRef } = createController(firstUrl);
        loadAudioSourceMock.mockResolvedValue({ kind: 'ok', audioSrc: streamUrl('two') });

        pendingResumeTimeRef.current = 42;
        await expect(controller.recoverOnlinePlaybackSource({
            failedSrc: firstUrl,
            resumeAt: undefined,
            autoplay: true,
            force: true,
        })).resolves.toEqual({ recovered: true });
        expect(pendingResumeTimeRef.current).toBe(42);

        await expect(controller.recoverOnlinePlaybackSource({
            failedSrc: streamUrl('two'),
            resumeAt: 0,
            autoplay: true,
            force: true,
        })).resolves.toEqual({ recovered: true });
        expect(pendingResumeTimeRef.current).toBe(42);

        await expect(controller.recoverOnlinePlaybackSource({
            failedSrc: streamUrl('two'),
            resumeAt: 85,
            autoplay: true,
            force: true,
        })).resolves.toEqual({ recovered: true });
        expect(pendingResumeTimeRef.current).toBe(85);
    });
});

describe('non-online playback source recovery', () => {
    const localSong = {
        id: 'local-1',
        name: 'Local Song',
        artists: [],
        album: { id: 'local-album', name: 'Local Album' },
        durationMs: 180_000,
        isLocal: true as const,
        localRef: { songId: 'local-1' },
        sourceRef: { kind: 'local' as const, mediaId: 'local-1' },
    } as unknown as SongResult;

    const navidromeSong = {
        id: 'navi-1',
        name: 'Navidrome Song',
        artists: [],
        album: { id: 'navi-album', name: 'Navidrome Album' },
        durationMs: 200_000,
        isNavidrome: true as const,
        navidromeData: {
            isNavidrome: true as const,
            navidromeData: { id: 'navi-1' },
        },
        sourceRef: { kind: 'navidrome' as const, mediaId: 'navi-1' },
    } as unknown as SongResult;

    beforeEach(() => {
        vi.clearAllMocks();
        getLocalSongMock.mockReset();
        loadLocalSongAudioMock.mockReset();
        getNavidromeConfigMock.mockReset();
        loadNavidromeSongAudioMock.mockReset();
    });

    it('reloads local song blob URL, revokes old blob URL, and preserves positive pendingResumeTimeRef', async () => {
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        const audioRef = ref<HTMLAudioElement | null>({ currentTime: 0, currentSrc: '' } as HTMLAudioElement);
        const blobUrlRef = ref<string | null>('blob:folia/old-local');
        const shouldAutoPlayRef = ref(false);
        const pendingResumeTimeRef = ref<number | null>(54);
        const fetchedAtRef = ref<number | null>(12345);

        askForSong(localSong);
        getLocalSongMock.mockResolvedValueOnce({ id: 'local-1', title: 'Local Song' });
        loadLocalSongAudioMock.mockResolvedValueOnce({ blobUrl: 'blob:folia/new-local', localSong: { id: 'local-1' } });

        const { recoverNonOnlinePlaybackSource } = createNonOnlineRecoveryController({
            audioRef,
            blobUrlRef,
            shouldAutoPlayRef,
            pendingResumeTimeRef,
            currentOnlineAudioUrlFetchedAtRef: fetchedAtRef,
        });

        await expect(recoverNonOnlinePlaybackSource({
            song: localSong,
            resumeAt: undefined,
            autoplay: true,
        })).resolves.toEqual({ recovered: true });

        expect(revoke).toHaveBeenCalledWith('blob:folia/old-local');
        expect(blobUrlRef.current).toBe('blob:folia/new-local');
        expect(pendingResumeTimeRef.current).toBe(54);
        expect(shouldAutoPlayRef.current).toBe(true);
        expect(fetchedAtRef.current).toBeNull();
        expect(setAudioSrcMock).toHaveBeenCalledWith('blob:folia/new-local');
        revoke.mockRestore();
    });

    it('revokes newly created local blob URL and reports stale when song switches mid-load', async () => {
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        const audioRef = ref<HTMLAudioElement | null>({ currentTime: 0, currentSrc: '' } as HTMLAudioElement);
        const blobUrlRef = ref<string | null>('blob:folia/active-other');
        const shouldAutoPlayRef = ref(false);
        const pendingResumeTimeRef = ref<number | null>(null);
        const fetchedAtRef = ref<number | null>(null);

        askForSong(localSong);
        getLocalSongMock.mockResolvedValueOnce({ id: 'local-1', title: 'Local Song' });
        let finishAudio!: (val: { blobUrl: string; localSong: { id: string } }) => void;
        loadLocalSongAudioMock.mockImplementationOnce(() => new Promise(resolve => { finishAudio = resolve; }));

        const { recoverNonOnlinePlaybackSource } = createNonOnlineRecoveryController({
            audioRef,
            blobUrlRef,
            shouldAutoPlayRef,
            pendingResumeTimeRef,
            currentOnlineAudioUrlFetchedAtRef: fetchedAtRef,
        });

        const recovery = recoverNonOnlinePlaybackSource({ song: localSong, autoplay: true });
        await Promise.resolve();
        askForSong(otherSong);
        finishAudio({ blobUrl: 'blob:folia/stale-local', localSong: { id: 'local-1' } });

        await expect(recovery).resolves.toEqual({ recovered: false, stale: true });
        expect(revoke).toHaveBeenCalledWith('blob:folia/stale-local');
        expect(revoke).not.toHaveBeenCalledWith('blob:folia/active-other');
        expect(blobUrlRef.current).toBe('blob:folia/active-other');
        expect(setAudioSrcMock).not.toHaveBeenCalled();
        revoke.mockRestore();
    });

    it('reloads Navidrome stream URL and reports unconfigured error when Navidrome config is missing', async () => {
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        const audioRef = ref<HTMLAudioElement | null>({ currentTime: 0, currentSrc: '' } as HTMLAudioElement);
        const blobUrlRef = ref<string | null>('blob:folia/prev');
        const shouldAutoPlayRef = ref(false);
        const pendingResumeTimeRef = ref<number | null>(33);
        const fetchedAtRef = ref<number | null>(999);

        askForSong(navidromeSong);
        const { recoverNonOnlinePlaybackSource } = createNonOnlineRecoveryController({
            audioRef,
            blobUrlRef,
            shouldAutoPlayRef,
            pendingResumeTimeRef,
            currentOnlineAudioUrlFetchedAtRef: fetchedAtRef,
        });

        getNavidromeConfigMock.mockReturnValueOnce(null);
        await expect(recoverNonOnlinePlaybackSource({ song: navidromeSong, autoplay: true })).resolves.toEqual({
            recovered: false,
            reason: 'navidrome-unconfigured',
            messageKey: 'foliaPlaylist.navidromeUnconfigured',
        });

        getNavidromeConfigMock.mockReturnValueOnce({ url: 'https://navidrome.example', username: 'u', password: 'p' });
        loadNavidromeSongAudioMock.mockReturnValueOnce({ streamUrl: 'https://navidrome.example/rest/stream?id=navi-1' });
        await expect(recoverNonOnlinePlaybackSource({ song: navidromeSong, autoplay: true })).resolves.toEqual({
            recovered: true,
        });

        expect(revoke).toHaveBeenCalledWith('blob:folia/prev');
        expect(blobUrlRef.current).toBeNull();
        expect(pendingResumeTimeRef.current).toBe(33);
        expect(setAudioSrcMock).toHaveBeenCalledWith('https://navidrome.example/rest/stream?id=navi-1');
        revoke.mockRestore();
    });
});
