import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    clearNavidromeConfig,
    clearStableUrlSaltCache,
    getCachedNavidromeServerProfile,
    getNavidromeConfigGeneration,
    isNavidromeSubsonicError,
    navidromeApi,
    refreshNavidromeServerProfile,
    saveNavidromeConfig,
    saveNavidromeServerProfile,
    subscribeNavidromeConfigChanges,
    type NavidromeSubsonicError,
} from '@/services/navidromeService';
import type { NavidromeConfig } from '@/types/navidrome';

// test/unit/navidrome/navidromeService.test.ts
// Covers P0 Navidrome discovery and playback-report API wiring.

const config: NavidromeConfig = {
    serverUrl: 'https://navidrome.test',
    username: 'folio',
    passwordHash: 'secret',
};

const okResponse = (payload: unknown) => ({
    ok: true,
    json: async () => payload,
});

const subsonicOk = (payload: Record<string, unknown> = {}) => ({
    'subsonic-response': {
        status: 'ok',
        version: '1.16.1',
        type: 'navidrome',
        serverVersion: '0.58.0',
        openSubsonic: true,
        ...payload,
    },
});

const stubIncrementingCrypto = () => {
    let saltSeed = 0;
    vi.stubGlobal('crypto', {
        getRandomValues: (array: Uint8Array) => {
            saltSeed += 1;
            for (let index = 0; index < array.length; index += 1) {
                array[index] = (saltSeed >> ((index % 4) * 8)) & 0xff;
            }
            return array;
        },
    });
};

describe('navidromeService P0 endpoints', () => {
    beforeEach(() => {
        vi.stubGlobal('crypto', {
            getRandomValues: (array: Uint8Array) => {
                array.fill(1);
                return array;
            },
        });
    });

    afterEach(() => {
        clearStableUrlSaltCache();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('sends scrobble boolean and time parameters', async () => {
        const fetchMock = vi.fn(async () => okResponse(subsonicOk())) as any;
        vi.stubGlobal('fetch', fetchMock);

        const success = await navidromeApi.scrobble(config, 'song-1', {
            submission: false,
            time: 123456,
        });

        expect(success).toBe(true);
        const url = new URL(fetchMock.mock.calls[0][0]);
        expect(url.pathname).toBe('/rest/scrobble');
        expect(url.searchParams.get('id')).toBe('song-1');
        expect(url.searchParams.get('submission')).toBe('false');
        expect(url.searchParams.get('time')).toBe('123456');
    });

    it('serializes array and boolean parameters for playlist updates', async () => {
        const fetchMock = vi.fn(async () => okResponse(subsonicOk())) as any;
        vi.stubGlobal('fetch', fetchMock);

        const success = await navidromeApi.updatePlaylist(config, 'playlist-1', {
            public: false,
            songIdsToAdd: ['a', 'b'],
            songIndexesToRemove: [0, 2],
        });

        expect(success).toBe(true);
        const url = new URL(fetchMock.mock.calls[0][0]);
        expect(url.pathname).toBe('/rest/updatePlaylist');
        expect(url.searchParams.get('public')).toBe('false');
        expect(url.searchParams.getAll('songIdToAdd')).toEqual(['a', 'b']);
        expect(url.searchParams.getAll('songIndexToRemove')).toEqual(['0', '2']);
    });

    it('requests enhanced songLyrics so Navidrome returns word cue timing', async () => {
        const fetchMock = vi.fn(async () => okResponse(subsonicOk({
            lyricsList: {
                structuredLyrics: [{
                    line: [{ start: 1000, value: 'One' }],
                    cueLine: [{ index: 0, start: 1000, end: 1200, value: 'One', cue: [{ start: 1000, end: 1200, value: 'One' }] }],
                }],
            },
        }))) as any;
        vi.stubGlobal('fetch', fetchMock);

        const lyrics = await navidromeApi.getLyricsBySongId(config, 'song-1');

        const url = new URL(fetchMock.mock.calls[0][0]);
        expect(url.pathname).toBe('/rest/getLyricsBySongId');
        expect(url.searchParams.get('id')).toBe('song-1');
        expect(url.searchParams.get('enhanced')).toBe('true');
        expect(lyrics?.[0].cueLine?.[0].cue?.[0].start).toBe(1000);
    });

    it('returns enhanced-LRC text embedded in the legacy getLyrics value field', async () => {
        const enhancedLrc = '<00:00.000>恋<00:00.608>の<00:00.912>う<00:01.216>た';
        const fetchMock = vi.fn(async () => okResponse(subsonicOk({
            lyrics: { artist: 'Yunomi', title: '恋のうた', value: enhancedLrc },
        }))) as any;
        vi.stubGlobal('fetch', fetchMock);

        await expect(navidromeApi.getLyrics(config, 'Yunomi', '恋のうた')).resolves.toBe(enhancedLrc);
        expect(new URL(fetchMock.mock.calls[0][0]).pathname).toBe('/rest/getLyrics');
    });

    it('loads ReplayGain from the getSong OpenSubsonic payload', async () => {
        const fetchMock = vi.fn(async () => okResponse(subsonicOk({
            song: {
                id: 'song-1',
                replayGain: { trackGain: -7.2, albumGain: -6.4, trackPeak: 0.9, albumPeak: 0.95 },
            },
        }))) as any;
        vi.stubGlobal('fetch', fetchMock);

        const song = await navidromeApi.getSong(config, 'song-1');

        const url = new URL(fetchMock.mock.calls[0][0]);
        expect(url.pathname).toBe('/rest/getSong');
        expect(url.searchParams.get('id')).toBe('song-1');
        expect(song?.replayGain).toEqual({ trackGain: -7.2, albumGain: -6.4, trackPeak: 0.9, albumPeak: 0.95 });
    });

    it('keeps generated media URLs stable across repeated renders', () => {
        stubIncrementingCrypto();

        const stableConfig = { ...config, username: 'stable-media-url' };

        const firstCoverUrl = navidromeApi.getCoverArtUrl(stableConfig, 'cover-1', 600);
        const secondCoverUrl = navidromeApi.getCoverArtUrl(stableConfig, 'cover-1', 600);
        const otherCoverUrl = navidromeApi.getCoverArtUrl(stableConfig, 'cover-2', 600);
        const firstStreamUrl = navidromeApi.getStreamUrl(stableConfig, 'song-1');
        const secondStreamUrl = navidromeApi.getStreamUrl(stableConfig, 'song-1');

        expect(secondCoverUrl).toBe(firstCoverUrl);
        expect(secondStreamUrl).toBe(firstStreamUrl);
        expect(new URL(otherCoverUrl).searchParams.get('s')).not.toBe(new URL(firstCoverUrl).searchParams.get('s'));
    });

    it('clears stable media URL salts when config is saved', () => {
        stubIncrementingCrypto();
        vi.stubGlobal('localStorage', {
            getItem: vi.fn(() => null),
            setItem: vi.fn(),
            removeItem: vi.fn(),
        });

        const firstCoverUrl = navidromeApi.getCoverArtUrl(config, 'cover-1', 600);
        saveNavidromeConfig(config);
        const secondCoverUrl = navidromeApi.getCoverArtUrl(config, 'cover-1', 600);

        expect(new URL(secondCoverUrl).searchParams.get('s')).not.toBe(new URL(firstCoverUrl).searchParams.get('s'));
    });

    it('evicts old stable media URL salts after many unique media URLs', () => {
        stubIncrementingCrypto();
        const stableConfig = { ...config, username: 'bounded-media-url-cache' };

        const firstCoverUrl = navidromeApi.getCoverArtUrl(stableConfig, 'cover-0', 600);
        for (let index = 1; index <= 600; index += 1) {
            navidromeApi.getCoverArtUrl(stableConfig, `cover-${index}`, 600);
        }
        const refreshedCoverUrl = navidromeApi.getCoverArtUrl(stableConfig, 'cover-0', 600);

        expect(new URL(refreshedCoverUrl).searchParams.get('s')).not.toBe(new URL(firstCoverUrl).searchParams.get('s'));
    });

    it('builds a server profile even when extension discovery fails', async () => {
        const fetchMock = vi.fn(async (rawUrl: string) => {
            const url = new URL(rawUrl);
            const endpoint = url.pathname.replace('/rest/', '');

            if (endpoint === 'getOpenSubsonicExtensions') {
                return { ok: false, status: 404, json: async () => ({}) };
            }

            if (endpoint === 'getUser') {
                return okResponse(subsonicOk({ user: { username: 'folio', scrobblingEnabled: true } }));
            }

            if (endpoint === 'getMusicFolders') {
                return okResponse(subsonicOk({
                    musicFolders: {
                        musicFolder: [{ id: 'music', name: 'Music' }],
                    },
                }));
            }

            if (endpoint === 'getLicense') {
                return okResponse(subsonicOk({ license: { valid: true } }));
            }

            return okResponse(subsonicOk());
        }) as any;
        vi.stubGlobal('fetch', fetchMock);

        const profile = await navidromeApi.getServerProfile(config);

        expect(profile.serverVersion).toBe('0.58.0');
        expect(profile.user?.username).toBe('folio');
        expect(profile.musicFolders).toEqual([{ id: 'music', name: 'Music' }]);
        expect(profile.license?.valid).toBe(true);
        expect(profile.openSubsonicExtensions).toEqual([]);
        expect(profile.capabilities.supportsFormPost).toBe(false);
    });
});

describe('navidromeService structured error handling', () => {
    beforeEach(() => {
        vi.stubGlobal('crypto', {
            getRandomValues: (array: Uint8Array) => {
                array.fill(1);
                return array;
            },
        });
    });

    afterEach(() => {
        clearStableUrlSaltCache();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('pingDetailed distinguishes ok, auth codes (40/41/50), HTTP errors, network errors, and protocol errors', async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(okResponse(subsonicOk()))
            .mockResolvedValueOnce(okResponse({ 'subsonic-response': { status: 'failed', error: { code: 40, message: 'Wrong username or password' } } }))
            .mockResolvedValueOnce(okResponse({ 'subsonic-response': { status: 'failed', error: { code: 41, message: 'Token auth not supported' } } }))
            .mockResolvedValueOnce(okResponse({ 'subsonic-response': { status: 'failed', error: { code: 50, message: 'User is not authorized' } } }))
            .mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({}) })
            .mockRejectedValueOnce(new TypeError('Failed to fetch'))
            .mockResolvedValueOnce(okResponse({ 'subsonic-response': { status: 'failed', error: { code: 70, message: 'Requested data not found' } } }));
        vi.stubGlobal('fetch', fetchMock);

        await expect(navidromeApi.pingDetailed(config)).resolves.toEqual({ ok: true });
        await expect(navidromeApi.pingDetailed(config)).resolves.toMatchObject({
            ok: false,
            error: { kind: 'auth', subsonicCode: 40 },
        });
        await expect(navidromeApi.pingDetailed(config)).resolves.toMatchObject({
            ok: false,
            error: { kind: 'auth', subsonicCode: 41 },
        });
        await expect(navidromeApi.pingDetailed(config)).resolves.toMatchObject({
            ok: false,
            error: { kind: 'auth', subsonicCode: 50 },
        });
        await expect(navidromeApi.pingDetailed(config)).resolves.toMatchObject({
            ok: false,
            error: { kind: 'http', httpStatus: 502 },
        });
        await expect(navidromeApi.pingDetailed(config)).resolves.toMatchObject({
            ok: false,
            error: { kind: 'network' },
        });
        await expect(navidromeApi.pingDetailed(config)).resolves.toMatchObject({
            ok: false,
            error: { kind: 'protocol', subsonicCode: 70, message: 'Requested data not found' },
        });
    });

    it('propagates NavidromeSubsonicError from core read APIs while returning empty results on status=ok', async () => {
        const authFailure = okResponse({
            'subsonic-response': { status: 'failed', error: { code: 40, message: 'Bad credentials' } },
        });
        vi.stubGlobal('fetch', vi.fn(async () => authFailure));

        for (const call of [
            () => navidromeApi.getAlbumList2(config),
            () => navidromeApi.getPlaylists(config),
            () => navidromeApi.getArtists(config),
            () => navidromeApi.getRandomSongs(config),
            () => navidromeApi.getStarred2(config),
            () => navidromeApi.search(config, 'test'),
        ]) {
            let caught: unknown;
            try {
                await call();
            } catch (error) {
                caught = error;
            }
            expect(isNavidromeSubsonicError(caught)).toBe(true);
            expect((caught as NavidromeSubsonicError).kind).toBe('auth');
            expect((caught as NavidromeSubsonicError).subsonicCode).toBe(40);
        }

        vi.stubGlobal('fetch', vi.fn(async () => okResponse(subsonicOk())));
        await expect(navidromeApi.getAlbumList2(config)).resolves.toEqual([]);
        await expect(navidromeApi.getPlaylists(config)).resolves.toEqual([]);
        await expect(navidromeApi.getArtists(config)).resolves.toEqual([]);
        await expect(navidromeApi.getRandomSongs(config)).resolves.toEqual([]);
        await expect(navidromeApi.getStarred2(config)).resolves.toEqual([]);
        await expect(navidromeApi.search(config, 'test')).resolves.toEqual({});
    });

    it('throws structured errors from strict playlist write APIs and rejects missing playlist payload', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })));
        await expect(navidromeApi.createPlaylistOrThrow(config, 'My List', ['s1'])).rejects.toMatchObject({
            kind: 'http',
            httpStatus: 500,
        });
        await expect(navidromeApi.updatePlaylistOrThrow(config, 'pl-1', { name: 'Renamed' })).rejects.toMatchObject({
            kind: 'http',
            httpStatus: 500,
        });
        await expect(navidromeApi.deletePlaylistOrThrow(config, 'pl-1')).rejects.toMatchObject({
            kind: 'http',
            httpStatus: 500,
        });

        // Legacy wrappers still tolerate failure as null/false
        await expect(navidromeApi.createPlaylist(config, 'My List')).resolves.toBeNull();
        await expect(navidromeApi.updatePlaylist(config, 'pl-1', { name: 'Renamed' })).resolves.toBe(false);
        await expect(navidromeApi.deletePlaylist(config, 'pl-1')).resolves.toBe(false);

        // createPlaylistOrThrow rejects when status=ok omits the playlist object
        vi.stubGlobal('fetch', vi.fn(async () => okResponse(subsonicOk({}))));
        await expect(navidromeApi.createPlaylistOrThrow(config, 'Missing')).rejects.toMatchObject({
            kind: 'protocol',
        });
    });

    it('throws structured errors from *OrThrow detail and star APIs while keeping legacy wrappers tolerant', async () => {
        const authFailure = okResponse({
            'subsonic-response': { status: 'failed', error: { code: 40, message: 'Bad credentials' } },
        });
        vi.stubGlobal('fetch', vi.fn(async () => authFailure));

        await expect(navidromeApi.getAlbumOrThrow(config, 'al-1')).rejects.toMatchObject({
            kind: 'auth',
            subsonicCode: 40,
            endpoint: 'getAlbum',
        });
        await expect(navidromeApi.getPlaylistOrThrow(config, 'pl-1')).rejects.toMatchObject({
            kind: 'auth',
            subsonicCode: 40,
            endpoint: 'getPlaylist',
        });
        await expect(navidromeApi.getArtistOrThrow(config, 'ar-1')).rejects.toMatchObject({
            kind: 'auth',
            subsonicCode: 40,
            endpoint: 'getArtist',
        });
        await expect(navidromeApi.starOrThrow(config, 'song-1')).rejects.toMatchObject({
            kind: 'auth',
            subsonicCode: 40,
            endpoint: 'star',
        });
        await expect(navidromeApi.unstarOrThrow(config, 'song-1')).rejects.toMatchObject({
            kind: 'auth',
            subsonicCode: 40,
            endpoint: 'unstar',
        });

        // Legacy wrappers preserve null / false behavior
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        await expect(navidromeApi.getAlbum(config, 'al-1')).resolves.toBeNull();
        await expect(navidromeApi.getPlaylist(config, 'pl-1')).resolves.toBeNull();
        await expect(navidromeApi.getArtist(config, 'ar-1')).resolves.toBeNull();
        await expect(navidromeApi.star(config, 'song-1')).resolves.toBe(false);
        await expect(navidromeApi.unstar(config, 'song-1')).resolves.toBe(false);
        errorSpy.mockRestore();

        // Missing entity payload on status=ok rejects with protocol error
        vi.stubGlobal('fetch', vi.fn(async () => okResponse(subsonicOk({}))));
        await expect(navidromeApi.getAlbumOrThrow(config, 'al-1')).rejects.toMatchObject({
            kind: 'protocol',
            endpoint: 'getAlbum',
        });
        await expect(navidromeApi.getPlaylistOrThrow(config, 'pl-1')).rejects.toMatchObject({
            kind: 'protocol',
            endpoint: 'getPlaylist',
        });
        await expect(navidromeApi.getArtistOrThrow(config, 'ar-1')).rejects.toMatchObject({
            kind: 'protocol',
            endpoint: 'getArtist',
        });
        await expect(navidromeApi.starOrThrow(config, 'song-1')).resolves.toBeUndefined();
        await expect(navidromeApi.unstarOrThrow(config, 'song-1')).resolves.toBeUndefined();
    });

    it('increments config generation, notifies subscribers, and drops stale server profile writes after clear', async () => {
        const storage = new Map<string, string>();
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => { storage.set(key, String(value)); },
            removeItem: (key: string) => { storage.delete(key); },
        });

        const listener = vi.fn();
        const unsubscribe = subscribeNavidromeConfigChanges(listener);
        const startGen = getNavidromeConfigGeneration();

        saveNavidromeConfig(config);
        expect(getNavidromeConfigGeneration()).toBe(startGen + 1);
        expect(listener).toHaveBeenCalledTimes(1);

        let resolveProfile!: (profile: Awaited<ReturnType<typeof navidromeApi.getServerProfile>>) => void;
        vi.spyOn(navidromeApi, 'getServerProfile').mockImplementation(
            () => new Promise((resolve) => { resolveProfile = resolve; }),
        );

        const pendingRefresh = refreshNavidromeServerProfile(config);
        clearNavidromeConfig();
        expect(getNavidromeConfigGeneration()).toBe(startGen + 2);
        expect(listener).toHaveBeenCalledTimes(2);

        resolveProfile({
            fetchedAt: 1,
            openSubsonic: true,
            openSubsonicExtensions: [],
            capabilities: {
                openSubsonic: true,
                extensionVersions: {},
                supportsApiKeyAuthentication: false,
                supportsFormPost: false,
                supportsPlaybackReport: false,
                supportsSongLyrics: false,
                supportsTranscoding: false,
            },
            user: null,
            musicFolders: [],
            license: null,
        });

        await expect(pendingRefresh).resolves.toBeNull();
        expect(getCachedNavidromeServerProfile()).toBeNull();

        unsubscribe();
        saveNavidromeConfig(config);
        expect(listener).toHaveBeenCalledTimes(2);
    });

    it('clears cached server profile when switching serverUrl or username, and keeps it on same-server password update', () => {
        const storage = new Map<string, string>();
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => { storage.set(key, String(value)); },
            removeItem: (key: string) => { storage.delete(key); },
        });

        const serverProfile = {
            fetchedAt: 100,
            serverVersion: '0.58.0',
            openSubsonic: true,
            openSubsonicExtensions: [],
            capabilities: {
                openSubsonic: true,
                extensionVersions: {},
                supportsApiKeyAuthentication: false,
                supportsFormPost: false,
                supportsPlaybackReport: false,
                supportsSongLyrics: false,
                supportsTranscoding: false,
            },
            user: { username: 'folio' },
            musicFolders: [],
            license: null,
        };

        saveNavidromeConfig({ serverUrl: 'https://server-a.test', username: 'folio', passwordHash: 'pw1' });
        saveNavidromeServerProfile(serverProfile);
        expect(getCachedNavidromeServerProfile()?.serverVersion).toBe('0.58.0');

        // Same server + username (ignoring trailing slash / case) with a new password keeps the cached profile.
        saveNavidromeConfig({ serverUrl: 'HTTPS://SERVER-A.TEST///', username: 'folio', passwordHash: 'pw2' });
        expect(getCachedNavidromeServerProfile()?.serverVersion).toBe('0.58.0');

        // Switching username clears cached server profile.
        saveNavidromeConfig({ serverUrl: 'https://server-a.test', username: 'other-user', passwordHash: 'pw2' });
        expect(getCachedNavidromeServerProfile()).toBeNull();

        // Restore profile, then switch serverUrl -> clears cached server profile.
        saveNavidromeServerProfile(serverProfile);
        expect(getCachedNavidromeServerProfile()?.serverVersion).toBe('0.58.0');
        saveNavidromeConfig({ serverUrl: 'https://server-b.test', username: 'other-user', passwordHash: 'pw2' });
        expect(getCachedNavidromeServerProfile()).toBeNull();
    });
});
