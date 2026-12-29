import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import { OnlineProviderError } from '@/types/onlineMusic';
import { notifyAudioCached } from '@/services/audioCache';
import { getSongResourceCacheKey } from '@/services/onlineMusic/resourceKeys';
import { recordAndroidNetworkState, resetAndroidNetworkStateForTests } from '@/services/androidNetworkState';
import {
    clearPrefetchRuntime,
    getPrefetchWindowKey,
    getPrefetchedData,
    prefetchNearbySongs,
    resolvePrefetchAudioUrl,
    shouldRefreshPrefetchAfterQueueEdit,
    updatePrefetchedAudioUrl,
} from '@/services/prefetchService';
import type * as ProfileServiceModule from '@/services/automix/profileService';
import type * as ResourceCacheModule from '@/services/onlineMusic/resourceCache';
import { useAutomixSettingsStore } from '@/stores/useAutomixSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';

// test/unit/prefetchService.test.ts

const mocks = vi.hoisted(() => ({
    getAudioSource: vi.fn(),
    getLyrics: vi.fn(),
    hasCachedSongAudio: vi.fn(),
    onlineRequestCooldown: vi.fn(),
    noteOnlineRequestCooldown: vi.fn(),
    ensureTrackProfile: vi.fn(),
    setAnalysisScope: vi.fn(),
}));

vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        getAudioSource: (...args: unknown[]) => mocks.getAudioSource(...args),
        getLyrics: (...args: unknown[]) => mocks.getLyrics(...args),
        canPlaySong: () => true,
        canPlayExternally: () => false,
        prefersOwnWordByWordLyrics: () => false,
        resolveAudioQuality: (_providerId: string, quality: string) => quality,
        // Every source here is enabled (Folium 2.0 §5.3: what was prefetched for a source used only for matching is not handed out).
        isSourceSwitchedOn: () => true,
    },
}));
vi.mock('@/services/onlineMusic/resourceCache', async (importOriginal) => ({
    ...await importOriginal<typeof ResourceCacheModule>(),
    hasCachedSongAudio: (...args: unknown[]) => mocks.hasCachedSongAudio(...args),
}));
vi.mock('@/services/onlineMusic/failure/onlineRequestCooldown', () => ({
    onlineRequestCooldown: (...args: unknown[]) => mocks.onlineRequestCooldown(...args),
    noteOnlineRequestCooldown: (...args: unknown[]) => mocks.noteOnlineRequestCooldown(...args),
}));
vi.mock('@/services/automix/profileService', async (importOriginal) => ({
    ...await importOriginal<typeof ProfileServiceModule>(),
    ensureTrackProfile: (...args: unknown[]) => mocks.ensureTrackProfile(...args),
    setAnalysisScope: (...args: unknown[]) => mocks.setAnalysisScope(...args),
}));

const song: SongResult = {
    id: 'prefetch-song',
    name: 'Song',
    artists: [],
    album: { id: 'album', name: 'Album' },
    durationMs: 1000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: 'prefetch-song' },
};

describe('prefetched online ReplayGain metadata', () => {
    beforeEach(() => clearPrefetchRuntime());

    it('keeps ReplayGain alongside a prefetched URL', () => {
        updatePrefetchedAudioUrl(song, 'https://audio.test/song.flac', 'high', {
            trackGain: -7.1,
            trackPeak: 0.9,
        });

        expect(getPrefetchedData(song, 'high')).toMatchObject({
            audioUrl: 'https://audio.test/song.flac',
            replayGain: { trackGain: -7.1, trackPeak: 0.9 },
        });
    });

    it('keeps the media-cache sentinel, which has no quality to mismatch', () => {
        // 'CACHED_IN_DB' says the bytes are already on disk. It is not a URL, so there is nothing
        // to re-fetch at a different quality - but the mismatch branch answered by nulling it,
        // and a cached track therefore reported itself as uncached the first time anything asked.
        updatePrefetchedAudioUrl(song, 'CACHED_IN_DB', 'standard');

        expect(getPrefetchedData(song, 'hires')).toMatchObject({ audioUrl: 'CACHED_IN_DB' });
    });

    it('invalidates URL metadata together on a quality mismatch', () => {
        updatePrefetchedAudioUrl(song, 'https://audio.test/song.flac', 'high', { trackGain: -7.1 });

        expect(getPrefetchedData(song, 'lossless')).toMatchObject({
            audioUrl: null,
            replayGain: undefined,
        });
    });

    it('promotes a prefetched URL entry to CACHED_IN_DB once bytes land in the media cache', () => {
        updatePrefetchedAudioUrl(song, 'https://audio.test/song.flac', 'high', { trackGain: -7.1 });
        notifyAudioCached(getSongResourceCacheKey('audio', song));

        expect(getPrefetchedData(song, 'high')).toMatchObject({
            audioUrl: 'CACHED_IN_DB',
            audioUrlQuality: null,
        });
    });
});

describe('prefetch window key', () => {
    const track = (id: string): SongResult => ({
        ...song,
        id,
        sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
    });
    const queue = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(track);

    it('changes only when the songs around the playing one change', () => {
        const current = queue[2];
        const window = getPrefetchWindowKey(current, queue);
        // 窗口（b c d e）外的编辑（把 g 挪到 f 前面）不需要重新预取。
        expect(getPrefetchWindowKey(current, [queue[0], queue[1], queue[2], queue[3], queue[4], queue[6], queue[5]])).toBe(window);
        // 下一首换了（把 f 挪到正在播放的下一首）就要。
        expect(getPrefetchWindowKey(current, [queue[0], queue[1], queue[2], queue[5], queue[3], queue[4], queue[6]])).not.toBe(window);
        // 上一首换了也要（「上一首」是预取的）。
        expect(getPrefetchWindowKey(current, [queue[1], queue[0], queue[2], queue[3], queue[4], queue[5], queue[6]])).not.toBe(window);
    });

    it('is empty when the playing song is not in the queue', () => {
        expect(getPrefetchWindowKey(track('z'), queue)).toBe('');
    });
});

describe('prefetch refresh after an in-place queue edit', () => {
    const track = (id: string): SongResult => ({
        ...song,
        id,
        sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
    });
    const queue = ['a', 'b', 'c', 'd', 'e', 'f'].map(track);
    const current = queue[1];

    it('refreshes only when the window around the playing song changed', () => {
        expect(shouldRefreshPrefetchAfterQueueEdit(current, queue, [queue[0], queue[1], queue[4], queue[2], queue[3], queue[5]])).toBe(true);
        expect(shouldRefreshPrefetchAfterQueueEdit(current, queue, [queue[0], queue[1], queue[2], queue[3], queue[5], queue[4]])).toBe(false);
        expect(shouldRefreshPrefetchAfterQueueEdit(current, queue, queue)).toBe(false);
        expect(shouldRefreshPrefetchAfterQueueEdit(null, queue, [...queue].reverse())).toBe(false);
    });

    it('leaves the prefetch alone when the playing song was removed from the queue', () => {
        // 新窗口键为空：invalidateAndRefetch 会删掉当前歌的预取、中止邻近预取又不重启，所以不刷新。
        expect(shouldRefreshPrefetchAfterQueueEdit(current, queue, queue.filter(item => item !== current))).toBe(false);
    });

    it('does not refresh a queue left with only the playing song', () => {
        expect(shouldRefreshPrefetchAfterQueueEdit(current, queue, [current])).toBe(false);
    });
});

// 预取只在成功时写；失败、冷却和被新队列取代的结果都返回 null，调用方什么都不写。
describe('resolvePrefetchAudioUrl', () => {
    const signal = () => new AbortController().signal;

    beforeEach(() => {
        clearPrefetchRuntime();
        vi.clearAllMocks();
        mocks.hasCachedSongAudio.mockResolvedValue(false);
        mocks.onlineRequestCooldown.mockReturnValue(null);
        mocks.getAudioSource.mockResolvedValue({
            url: 'https://audio.test/song.flac',
            fetchedAt: 0,
            quality: 'high',
            replayGain: { trackGain: -6 },
        });
        vi.spyOn(console, 'log').mockImplementation(() => { });
        vi.spyOn(console, 'warn').mockImplementation(() => { });
    });

    it('returns the provider URL and its ReplayGain', async () => {
        await expect(resolvePrefetchAudioUrl(song, 'high', signal())).resolves.toEqual({
            audioUrl: 'https://audio.test/song.flac',
            replayGain: { trackGain: -6 },
        });
        expect(mocks.getAudioSource).toHaveBeenCalledWith(song, 'high');
    });

    it('answers the media-cache sentinel without asking the provider', async () => {
        mocks.hasCachedSongAudio.mockResolvedValue(true);

        await expect(resolvePrefetchAudioUrl(song, 'high', signal())).resolves.toEqual({ audioUrl: 'CACHED_IN_DB' });
        expect(mocks.getAudioSource).not.toHaveBeenCalled();
    });

    it('writes nothing when the provider fails or gives no URL', async () => {
        mocks.getAudioSource.mockRejectedValueOnce(new OnlineProviderError('not-playable', 'no link', 'netease'));
        await expect(resolvePrefetchAudioUrl(song, 'high', signal())).resolves.toBeNull();

        mocks.getAudioSource.mockResolvedValueOnce(null);
        await expect(resolvePrefetchAudioUrl(song, 'high', signal())).resolves.toBeNull();

        mocks.getAudioSource.mockResolvedValueOnce({ url: '', fetchedAt: 0, quality: 'high' });
        await expect(resolvePrefetchAudioUrl(song, 'high', signal())).resolves.toBeNull();

        expect(getPrefetchedData(song)).toBeNull();
    });

    it('rejects a URL the loader would also refuse, so a prefetch cannot smuggle it past the guard', async () => {
        mocks.getAudioSource.mockResolvedValueOnce({ url: 'javascript:alert(1)', fetchedAt: 0, quality: 'high' });
        await expect(resolvePrefetchAudioUrl(song, 'high', signal())).resolves.toBeNull();

        mocks.getAudioSource.mockResolvedValueOnce({ url: '   ', fetchedAt: 0, quality: 'high' });
        await expect(resolvePrefetchAudioUrl(song, 'high', signal())).resolves.toBeNull();
    });

    it('does not ask the provider while it is cooling down', async () => {
        mocks.onlineRequestCooldown.mockReturnValue({ remainingMs: 12_000 });

        await expect(resolvePrefetchAudioUrl(song, 'high', signal())).resolves.toBeNull();
        expect(mocks.onlineRequestCooldown).toHaveBeenCalledWith('netease', 'prefetch');
        expect(mocks.getAudioSource).not.toHaveBeenCalled();
    });

    it('hands a failure that asks to wait to the cooldown, for the provider', async () => {
        mocks.getAudioSource.mockRejectedValueOnce(
            new OnlineProviderError('network', 'slow down', 'netease', undefined, 429, 30_000),
        );

        await expect(resolvePrefetchAudioUrl(song, 'high', signal())).resolves.toBeNull();
        expect(mocks.noteOnlineRequestCooldown).toHaveBeenCalledTimes(1);
        expect(mocks.noteOnlineRequestCooldown).toHaveBeenCalledWith(expect.objectContaining({
            case: 'retry-later',
            operation: 'audio',
            providerId: 'netease',
            facts: expect.objectContaining({ httpStatus: 429, retryAfterMs: 30_000 }),
        }));
    });

    it('drops a URL that arrives after the prefetch was superseded', async () => {
        const controller = new AbortController();
        mocks.getAudioSource.mockImplementationOnce(async () => {
            controller.abort();
            return { url: 'https://audio.test/stale.flac', fetchedAt: 0, quality: 'high' };
        });

        await expect(resolvePrefetchAudioUrl(song, 'high', controller.signal)).resolves.toBeNull();
        expect(getPrefetchedData(song)).toBeNull();
    });

    it('does not ask the provider once aborted during the media-cache check', async () => {
        const controller = new AbortController();
        mocks.hasCachedSongAudio.mockImplementationOnce(async () => {
            controller.abort();
            return false;
        });

        await expect(resolvePrefetchAudioUrl(song, 'high', controller.signal)).resolves.toBeNull();
        expect(mocks.getAudioSource).not.toHaveBeenCalled();
    });

    it('skips remote provider requests under Android Data Saver while still returning cached audio', async () => {
        recordAndroidNetworkState({
            seq: 1,
            connected: true,
            validated: true,
            transport: 'cellular',
            metered: true,
            dataSaver: true,
            reason: 'data-saver',
        });

        try {
            await expect(resolvePrefetchAudioUrl(song, 'high', signal())).resolves.toBeNull();
            expect(mocks.getAudioSource).not.toHaveBeenCalled();

            mocks.hasCachedSongAudio.mockResolvedValueOnce(true);
            await expect(resolvePrefetchAudioUrl(song, 'high', signal())).resolves.toEqual({ audioUrl: 'CACHED_IN_DB' });
            expect(mocks.getAudioSource).not.toHaveBeenCalled();
        } finally {
            resetAndroidNetworkStateForTests();
        }
    });
});

describe('Android metered and Data Saver prefetch policy', () => {
    const track = (id: string, name: string): SongResult => ({
        ...song,
        id,
        name,
        sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
    });
    const localTrack = (id: string, name: string): SongResult => ({
        ...song,
        id,
        name,
        sourceRef: { kind: 'local', mediaId: id },
    });

    const prevSong = track('p1', 'Prev');
    const currentSong = track('c1', 'Current');
    const next1 = track('n1', 'Next1');
    const next2 = track('n2', 'Next2');
    const queue = [prevSong, currentSong, next1, next2];

    beforeEach(() => {
        clearPrefetchRuntime();
        resetAndroidNetworkStateForTests();
        vi.clearAllMocks();
        mocks.hasCachedSongAudio.mockResolvedValue(false);
        mocks.onlineRequestCooldown.mockReturnValue(null);
        mocks.getAudioSource.mockImplementation(async (target: SongResult) => ({
            url: `https://audio.test/${target.id}.mp3`,
            fetchedAt: 0,
            quality: 'high',
        }));
        mocks.getLyrics.mockResolvedValue({
            lyrics: null,
            mainText: null,
            wordByWordText: null,
            translationText: null,
            isPureMusic: true,
            chorusRanges: [],
        });
        vi.stubGlobal('window', globalThis);
        vi.stubGlobal('requestIdleCallback', (run: () => void) => {
            const id = setTimeout(run, 0);
            return id as unknown as number;
        });
        vi.stubGlobal('cancelIdleCallback', (id: number) => {
            clearTimeout(id);
        });
        vi.spyOn(console, 'log').mockImplementation(() => { });
        vi.spyOn(console, 'warn').mockImplementation(() => { });
        useAutomixSettingsStore.setState({ automixEnabled: true });
        usePlaybackStore.setState({ replayGainMode: 'off', isFmMode: false });
    });

    afterEach(() => {
        clearPrefetchRuntime();
        resetAndroidNetworkStateForTests();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        useAutomixSettingsStore.setState({ automixEnabled: false });
        usePlaybackStore.setState({ replayGainMode: 'off', isFmMode: false });
    });

    it('narrows prefetch to only next1 on metered networks and skips remote ensureTrackProfile', async () => {
        recordAndroidNetworkState({
            seq: 1,
            connected: true,
            validated: true,
            transport: 'cellular',
            metered: true,
            dataSaver: false,
            reason: 'cellular',
        });

        await prefetchNearbySongs(currentSong, queue, 'high');
        await new Promise(resolve => setTimeout(resolve, 25));

        expect(mocks.getAudioSource).toHaveBeenCalledTimes(1);
        expect(mocks.getAudioSource).toHaveBeenCalledWith(next1, 'high');
        expect(mocks.ensureTrackProfile).not.toHaveBeenCalled();

        // Prefetch window key also converges to current + next1 only.
        expect(getPrefetchWindowKey(currentSong, queue)).toBe(
            `${getSongResourceCacheKey('audio', currentSong)}|${getSongResourceCacheKey('audio', next1)}`,
        );
    });

    it('allows offline ensureTrackProfile for cached or local tracks even on metered or Data Saver networks', async () => {
        recordAndroidNetworkState({
            seq: 1,
            connected: true,
            validated: true,
            transport: 'cellular',
            metered: true,
            dataSaver: true,
            reason: 'data-saver',
        });

        const localCurrent = localTrack('local-c', 'LocalCurrent');
        updatePrefetchedAudioUrl(next1, 'CACHED_IN_DB', 'high');

        await prefetchNearbySongs(localCurrent, [localCurrent, next1, next2], 'high');
        await new Promise(resolve => setTimeout(resolve, 25));

        expect(mocks.getAudioSource).not.toHaveBeenCalled();
        expect(mocks.ensureTrackProfile).toHaveBeenCalledTimes(2);
        expect(mocks.ensureTrackProfile).toHaveBeenNthCalledWith(1, expect.objectContaining({
            song: localCurrent,
            audioUrl: null,
        }));
        expect(mocks.ensureTrackProfile).toHaveBeenNthCalledWith(2, expect.objectContaining({
            song: next1,
            audioUrl: null,
        }));
    });

    it('aborts an in-flight prefetch queue immediately when network switches to Data Saver', async () => {
        recordAndroidNetworkState({
            seq: 1,
            connected: true,
            validated: true,
            transport: 'wifi',
            metered: false,
            dataSaver: false,
            reason: 'wifi',
        });

        let releaseFirstFetch!: () => void;
        const firstFetchBlocked = new Promise<void>(resolve => {
            releaseFirstFetch = resolve;
        });

        mocks.getAudioSource.mockImplementationOnce(async (target: SongResult) => {
            await firstFetchBlocked;
            return {
                url: `https://audio.test/${target.id}.mp3`,
                fetchedAt: 0,
                quality: 'high',
            };
        });

        await prefetchNearbySongs(currentSong, queue, 'high');
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(mocks.getAudioSource).toHaveBeenCalledTimes(1);
        expect(mocks.getAudioSource).toHaveBeenCalledWith(next1, 'high');

        // Transition to Data Saver while next1 is in flight: must abort immediately and never prefetch next2/prevSong.
        recordAndroidNetworkState({
            seq: 2,
            connected: true,
            validated: true,
            transport: 'cellular',
            metered: true,
            dataSaver: true,
            reason: 'data-saver',
        });

        releaseFirstFetch();
        await new Promise(resolve => setTimeout(resolve, 25));

        expect(mocks.getAudioSource).toHaveBeenCalledTimes(1);
        expect(getPrefetchedData(next1, 'high')?.audioUrl ?? null).toBeNull();
        expect(getPrefetchedData(next2, 'high')).toBeNull();
        expect(getPrefetchedData(prevSong, 'high')).toBeNull();
    });

    it('skips remote prefetch while offline and preserves offline ensureTrackProfile for local and cached tracks', async () => {
        recordAndroidNetworkState({
            seq: 1,
            connected: false,
            validated: false,
            transport: 'none',
            metered: false,
            dataSaver: false,
            reason: 'lost',
        });

        await prefetchNearbySongs(currentSong, queue, 'high');
        await new Promise(resolve => setTimeout(resolve, 25));

        expect(mocks.getAudioSource).not.toHaveBeenCalled();
        expect(mocks.getLyrics).not.toHaveBeenCalled();
        expect(mocks.ensureTrackProfile).not.toHaveBeenCalled();
        expect(console.log).toHaveBeenCalledWith('[Prefetch] Skipping remote prefetch while offline');
        expect(getPrefetchWindowKey(currentSong, queue)).toBe(getSongResourceCacheKey('audio', currentSong));

        // Local and cached tracks still run offline automix analysis while remote prefetch remains skipped.
        const localCurrent = localTrack('local-offline', 'LocalOffline');
        updatePrefetchedAudioUrl(next1, 'CACHED_IN_DB', 'high');

        await prefetchNearbySongs(localCurrent, [localCurrent, next1, next2], 'high');
        await new Promise(resolve => setTimeout(resolve, 25));

        expect(mocks.getAudioSource).not.toHaveBeenCalled();
        expect(mocks.ensureTrackProfile).toHaveBeenCalledTimes(2);
        expect(mocks.ensureTrackProfile).toHaveBeenNthCalledWith(1, expect.objectContaining({
            song: localCurrent,
            audioUrl: null,
        }));
        expect(mocks.ensureTrackProfile).toHaveBeenNthCalledWith(2, expect.objectContaining({
            song: next1,
            audioUrl: null,
        }));
    });

    it('aborts an in-flight prefetch queue immediately when network goes offline', async () => {
        recordAndroidNetworkState({
            seq: 1,
            connected: true,
            validated: true,
            transport: 'wifi',
            metered: false,
            dataSaver: false,
            reason: 'wifi',
        });

        let releaseFirstFetch: (() => void) | undefined;
        const firstFetchBlocked = new Promise<void>(resolve => {
            releaseFirstFetch = resolve;
        });

        mocks.getAudioSource.mockImplementationOnce(async (target: SongResult) => {
            await firstFetchBlocked;
            return {
                url: `https://audio.test/${target.id}.mp3`,
                fetchedAt: 0,
                quality: 'high',
            };
        });

        await prefetchNearbySongs(currentSong, queue, 'high');
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(mocks.getAudioSource).toHaveBeenCalledTimes(1);
        expect(mocks.getAudioSource).toHaveBeenCalledWith(next1, 'high');

        // Transition offline while next1 is in flight: must abort immediately and never prefetch next2/prevSong.
        recordAndroidNetworkState({
            seq: 2,
            connected: false,
            validated: false,
            transport: 'none',
            metered: false,
            dataSaver: false,
            reason: 'lost',
        });

        releaseFirstFetch?.();
        await new Promise(resolve => setTimeout(resolve, 25));

        expect(mocks.getAudioSource).toHaveBeenCalledTimes(1);
        expect(getPrefetchedData(next1, 'high')?.audioUrl ?? null).toBeNull();
        expect(getPrefetchedData(next2, 'high')).toBeNull();
        expect(getPrefetchedData(prevSong, 'high')).toBeNull();
    });
});
