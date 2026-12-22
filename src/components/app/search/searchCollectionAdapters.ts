import type { UnifiedSong } from '../../../types';
import type { MediaId, OmniCollection, ProviderCollection } from '../../../types/onlineMusic';
import { createOnlineGridViewCollection, type GridViewCollectionDescriptor } from '../home/gridViewCollectionAdapters';
import { getPlaybackSourceRef } from '../../../utils/appPlaybackGuards';
import { resolveSongCatalogRef } from '../../../services/onlineMusic/catalogRefs';
import { getSongCoverUrl } from '../../../services/onlineMusic/songMetadata';

// src/components/app/search/searchCollectionAdapters.ts

const getTrackCoverUrl = (track: UnifiedSong) => getSongCoverUrl(track);

export const createSearchArtistCollection = (
    track: UnifiedSong,
    artistName: string,
    artistId?: MediaId,
    entityId?: string,
): Promise<GridViewCollectionDescriptor | null> => {
    const coverUrl = getTrackCoverUrl(track);

    if (track.isLocal) {
        const songId = track.localRef?.songId;
        if (!songId || !entityId) return Promise.resolve(null);
        return Promise.resolve({
            source: 'local',
            id: entityId,
            entityId,
            name: artistName,
            type: 'artist',
            coverUrl,
            songIds: [songId],
        });
    }

    if (track.isNavidrome) {
        const navidromeArtistId = track.navidromeData?.artistId;
        if (!navidromeArtistId) return Promise.resolve(null);
        return Promise.resolve({
            source: 'navidrome',
            id: navidromeArtistId,
            name: artistName,
            type: 'artist',
            coverUrl,
        });
    }

    const sourceRef = getPlaybackSourceRef(track);
    if (sourceRef.kind !== 'online') return Promise.resolve(null);
    return resolveSongCatalogRef(track, 'artist', {
        id: artistId ?? '',
        name: artistName,
        ...(entityId ? { entityId } : {}),
    }).then(ref => ref ? ({
        source: 'online' as const,
        providerId: ref.providerId,
        id: ref.id,
        name: artistName,
        type: 'artist',
        coverUrl,
    }) : null);
};

/** Maps a resolved search artist descriptor into an Android Touch Home collection, or null if unsupported on Touch Home. */
export const toAndroidTouchArtistCollection = (
    collection: GridViewCollectionDescriptor,
    artistName: string,
): ProviderCollection | null => {
    if (collection.source === 'online') {
        return {
            id: collection.id,
            providerId: collection.providerId,
            type: collection.type,
            name: collection.name,
            ...(collection.coverUrl ? { coverUrl: collection.coverUrl } : {}),
            ...(collection.description ? { description: collection.description } : {}),
            ...(collection.artists ? { artists: collection.artists } : {}),
            ...(collection.trackCount !== undefined ? { trackCount: collection.trackCount } : {}),
            ...(collection.providerData ? { providerData: collection.providerData } : {}),
        };
    }
    if (collection.source === 'local') {
        return {
            id: `local_artist:${artistName}`,
            providerId: 'local',
            type: 'local_artist',
            name: artistName,
            ...(collection.coverUrl ? { coverUrl: collection.coverUrl } : {}),
            providerData: { localArtistName: artistName },
        };
    }
    return null;
};

export const createSearchAlbumCollection = (
    track: UnifiedSong,
    albumName: string,
    albumId?: MediaId,
    entityId?: string,
): Promise<GridViewCollectionDescriptor | null> => {
    const coverUrl = getTrackCoverUrl(track);

    if (track.isLocal) {
        const songId = track.localRef?.songId;
        if (!songId || !entityId) return Promise.resolve(null);
        return Promise.resolve({
            source: 'local',
            id: entityId,
            entityId,
            name: albumName,
            type: 'album',
            coverUrl,
            songIds: [songId],
        });
    }

    if (track.isNavidrome) {
        const navidromeAlbumId = track.navidromeData?.albumId;
        if (!navidromeAlbumId) return Promise.resolve(null);
        return Promise.resolve({
            source: 'navidrome',
            id: navidromeAlbumId,
            name: albumName,
            type: 'album',
            coverUrl,
        });
    }

    const sourceRef = getPlaybackSourceRef(track);
    if (sourceRef.kind !== 'online') return Promise.resolve(null);
    return resolveSongCatalogRef(track, 'album', {
        id: albumId ?? '',
        name: albumName,
        coverUrl,
        ...(entityId ? { entityId } : {}),
    }).then(ref => ref ? ({
        source: 'online' as const,
        providerId: ref.providerId,
        id: ref.id,
        name: albumName,
        type: 'album',
        coverUrl,
    }) : null);
};

// A searched album or playlist opens as the collection it is, at the provider that found it.
export const createSearchResultCollection = (collection: OmniCollection): GridViewCollectionDescriptor => (
    createOnlineGridViewCollection(collection, collection.providerId)
);
