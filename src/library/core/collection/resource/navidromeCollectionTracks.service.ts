import type { SongResult } from '../../../../types';
import type { NavidromeConfig, SubsonicAlbum, SubsonicSong } from '../../../../types/navidrome';
import type { NavidromeGridViewCollectionDescriptor } from '../collection.contract';
import type { CollectionDetail } from '../../shared/resource.contract';
import { getNavidromeConfig, navidromeApi, NavidromeSubsonicError } from '../../../../services/navidromeService';
import { buildNavidromeQueue } from '../../../../services/playbackAdapters';

// src/library/core/collection/resource/navidromeCollectionTracks.service.ts
// Navidrome 集合的曲目：按集合类型调用对应的 Subsonic 接口，再统一转成播放用的歌曲。
// 原在 components/app/home/gridViewCollectionAdapters.ts，资源层在 services 里，不能反向依赖组件目录。

/** 当前 Navidrome 服务器的作用域：换服务器或换账号时，同 id 的集合不是同一份数据。 */
export const resolveNavidromeServerScope = (): string => {
    const config = getNavidromeConfig();
    return config ? `${config.serverUrl}|${config.username}` : '';
};

/** 专辑歌手（带 id，页头的歌手名可以点开歌手页）：OpenSubsonic 的 artists 优先，老服务器用 artistId + artist。 */
const navidromeAlbumArtists = (album: SubsonicAlbum): Pick<CollectionDetail, 'artists'> => {
    const artists = (album.artists ?? []).filter(artist => artist?.id && artist.name);
    if (artists.length) return { artists: artists.map(artist => ({ id: artist.id, name: artist.name })) };
    return album.artistId && album.artist ? { artists: [{ id: album.artistId, name: album.artist }] } : {};
};

/**
 * getAlbum 读回来的专辑信息，写法与首页专辑卡（navidromeHomeModel 的 buildNavidromeAlbumCards）一致：
 * 从歌曲、播放器、搜索跳到专辑时，集合描述里只有 id、名字和歌曲封面，页头的歌手、年份、流派、时长靠它补全。
 */
export const toNavidromeAlbumDetail = (config: NavidromeConfig, album: SubsonicAlbum): CollectionDetail => ({
    id: album.id,
    name: album.name,
    type: 'album',
    ...(album.coverArt ? { coverUrl: navidromeApi.getCoverArtUrl(config, album.coverArt, 600) } : {}),
    description: album.artist,
    trackCount: album.songCount,
    albumArtist: album.artist,
    ...navidromeAlbumArtists(album),
    albumYear: album.year,
    albumGenre: album.genre,
    albumDuration: album.duration,
    publishedAt: album.year ? new Date(album.year, 0, 1).getTime() : undefined,
});

// Loads Navidrome tracks for GridView without moving Navidrome service logic into GridView itself.
// `failed` says that a read failed or no server is set up to read from: the tracks are then not the
// whole collection, and `error` carries the structured failure reason (e.g. NavidromeSubsonicError).
// An artist's tracks may still be those of the albums that were read alongside the first album error.
// `detail` is the album's own information, for an album that was read.
export const resolveNavidromeGridViewTracks = async (
    descriptor: NavidromeGridViewCollectionDescriptor
): Promise<{ tracks: SongResult[]; failed: boolean; detail?: CollectionDetail; error?: unknown }> => {
    const config = getNavidromeConfig();
    if (!config) {
        return {
            tracks: [],
            failed: true,
            error: new NavidromeSubsonicError({
                kind: 'config',
                message: 'Navidrome is not configured',
            }),
        };
    }

    let subsonicSongs: SubsonicSong[] = [];
    let failed = false;
    let detail: CollectionDetail | undefined;
    let loadError: unknown;

    if (descriptor.type === 'album') {
        try {
            const albumDetail = await navidromeApi.getAlbumOrThrow(config, descriptor.id);
            subsonicSongs = albumDetail.song || [];
            detail = toNavidromeAlbumDetail(config, albumDetail);
        } catch (error) {
            console.error('[NavidromeCollectionTracks] Failed to load album:', error);
            failed = true;
            loadError = error;
        }
    } else if (descriptor.type === 'playlist') {
        try {
            const playlistDetail = await navidromeApi.getPlaylistOrThrow(config, descriptor.id);
            subsonicSongs = playlistDetail.entry || [];
        } catch (error) {
            console.error('[NavidromeCollectionTracks] Failed to load playlist:', error);
            failed = true;
            loadError = error;
        }
    } else if (descriptor.type === 'artist') {
        try {
            const artistDetail = await navidromeApi.getArtistOrThrow(config, descriptor.id);
            const albums = artistDetail.album || [];
            const albumResults = await Promise.allSettled(
                albums.map(album => navidromeApi.getAlbumOrThrow(config, album.id)),
            );
            for (const result of albumResults) {
                if (result.status === 'fulfilled') {
                    subsonicSongs.push(...(result.value.song || []));
                } else {
                    failed = true;
                    if (loadError === undefined) {
                        loadError = result.reason;
                    }
                }
            }
            if (failed && loadError !== undefined) {
                console.error('[NavidromeCollectionTracks] Failed to load artist albums:', loadError);
            }
        } catch (error) {
            console.error('[NavidromeCollectionTracks] Failed to load artist:', error);
            failed = true;
            loadError = error;
        }
    } else if (descriptor.type === 'random') {
        try {
            subsonicSongs = await navidromeApi.getRandomSongs(config, 100);
        } catch (error) {
            console.error('[NavidromeCollectionTracks] Failed to load random songs:', error);
            failed = true;
            loadError = error;
        }
    } else if (descriptor.type === 'favorites') {
        try {
            subsonicSongs = await navidromeApi.getStarred2(config);
        } catch (error) {
            console.error('[NavidromeCollectionTracks] Failed to load starred songs:', error);
            failed = true;
            loadError = error;
        }
    }

    const navidromeSongs = subsonicSongs.map(song => navidromeApi.toNavidromeSong(config, song));
    return {
        tracks: buildNavidromeQueue(navidromeSongs),
        failed,
        ...(detail ? { detail } : {}),
        ...(loadError !== undefined ? { error: loadError } : {}),
    };
};
