import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NavidromeGridViewCollectionDescriptor } from '@/library/core/collection/collection.contract';
import { resolveNavidromeGridViewTracks } from '@/library/core/collection/resource/navidromeCollectionTracks.service';
import {
    isNavidromeSubsonicError,
    navidromeApi,
    NavidromeSubsonicError,
} from '@/services/navidromeService';
import type { NavidromeConfig, SubsonicAlbum, SubsonicSong } from '@/types/navidrome';

// test/unit/library/core/navidromeCollectionTracks.test.ts
// Verifies structured NavidromeSubsonicError propagation across all Navidrome collection track loaders.

const config: NavidromeConfig = {
    serverUrl: 'https://navidrome.test',
    username: 'folio',
    passwordHash: 'secret',
};

const stubLocalStorage = (storedConfig: NavidromeConfig | null) => {
    const map = new Map<string, string>();
    if (storedConfig) {
        map.set('navidrome_config', JSON.stringify(storedConfig));
    }
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => { map.set(key, String(value)); },
        removeItem: (key: string) => { map.delete(key); },
    });
};

const descriptor = (
    type: NavidromeGridViewCollectionDescriptor['type'],
    id = 'col-1',
): NavidromeGridViewCollectionDescriptor => ({
    source: 'navidrome',
    id,
    name: 'Collection',
    type,
});

const subsonicSong = (id: string): SubsonicSong => ({
    id,
    title: `Song ${id}`,
    artist: 'Artist',
    album: 'Album',
    duration: 180,
} as SubsonicSong);

describe('resolveNavidromeGridViewTracks', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('returns a config NavidromeSubsonicError when Navidrome is not configured', async () => {
        stubLocalStorage(null);
        const result = await resolveNavidromeGridViewTracks(descriptor('album'));
        expect(result.failed).toBe(true);
        expect(result.tracks).toEqual([]);
        expect(isNavidromeSubsonicError(result.error)).toBe(true);
        expect((result.error as NavidromeSubsonicError).kind).toBe('config');
    });

    it('propagates structured errors for album, playlist, random, and favorites reads', async () => {
        stubLocalStorage(config);
        vi.spyOn(console, 'error').mockImplementation(() => {});

        const authErr = new NavidromeSubsonicError({
            kind: 'auth',
            subsonicCode: 40,
            message: 'Wrong username or password',
            endpoint: 'getAlbum',
        });
        const netErr = new NavidromeSubsonicError({
            kind: 'network',
            message: 'Failed to fetch',
            endpoint: 'getPlaylist',
        });
        const httpErr = new NavidromeSubsonicError({
            kind: 'http',
            httpStatus: 502,
            message: 'HTTP error: 502',
            endpoint: 'getRandomSongs',
        });
        const protoErr = new NavidromeSubsonicError({
            kind: 'protocol',
            message: 'Missing payload',
            endpoint: 'getStarred2',
        });

        vi.spyOn(navidromeApi, 'getAlbumOrThrow').mockRejectedValue(authErr);
        vi.spyOn(navidromeApi, 'getPlaylistOrThrow').mockRejectedValue(netErr);
        vi.spyOn(navidromeApi, 'getRandomSongs').mockRejectedValue(httpErr);
        vi.spyOn(navidromeApi, 'getStarred2').mockRejectedValue(protoErr);

        const albumRes = await resolveNavidromeGridViewTracks(descriptor('album', 'al-1'));
        expect(albumRes).toMatchObject({ failed: true, tracks: [], error: authErr });

        const playlistRes = await resolveNavidromeGridViewTracks(descriptor('playlist', 'pl-1'));
        expect(playlistRes).toMatchObject({ failed: true, tracks: [], error: netErr });

        const randomRes = await resolveNavidromeGridViewTracks(descriptor('random', '__navi_random__'));
        expect(randomRes).toMatchObject({ failed: true, tracks: [], error: httpErr });

        const favRes = await resolveNavidromeGridViewTracks(descriptor('favorites', '__navi_favorites__'));
        expect(favRes).toMatchObject({ failed: true, tracks: [], error: protoErr });
    });

    it('keeps partial artist tracks while carrying the first album error', async () => {
        stubLocalStorage(config);
        vi.spyOn(console, 'error').mockImplementation(() => {});

        const albumError = new NavidromeSubsonicError({
            kind: 'http',
            httpStatus: 503,
            message: 'HTTP error: 503',
            endpoint: 'getAlbum',
        });

        const album1: SubsonicAlbum = {
            id: 'al-1',
            name: 'Album 1',
            artist: 'Artist',
            artistId: 'ar-1',
            songCount: 1,
            duration: 180,
            created: '',
            song: [subsonicSong('s-1')],
        };
        const album2: SubsonicAlbum = {
            id: 'al-2',
            name: 'Album 2',
            artist: 'Artist',
            artistId: 'ar-1',
            songCount: 1,
            duration: 180,
            created: '',
        };

        vi.spyOn(navidromeApi, 'getArtistOrThrow').mockResolvedValue({
            id: 'ar-1',
            name: 'Artist',
            album: [album1, album2],
        });
        vi.spyOn(navidromeApi, 'getAlbumOrThrow').mockImplementation(async (_cfg, id) => {
            if (id === 'al-2') throw albumError;
            return album1;
        });

        const result = await resolveNavidromeGridViewTracks(descriptor('artist', 'ar-1'));
        expect(result.failed).toBe(true);
        expect(result.error).toBe(albumError);
        expect(result.tracks).toHaveLength(1);
    });
});
