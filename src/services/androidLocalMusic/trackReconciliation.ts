import type { LocalSong } from '../../types';
import { getLocalSongsByIds, saveLocalSongs } from '../db';
import { removeDeletedLocalSongsFromFoliaPlaylists } from '../foliaPlaylist/foliaPlaylistService';
import { deleteUnreferencedLocalCoverAssets } from '../localCoverAssetService';
import { generateId } from '../localMusic/pathAndSnapshot';
import {
    SAVE_SONGS_BATCH_SIZE,
    type PreparedAndroidTrack,
    type PreparedReusedTrack,
    type PreparedUpdatedTrack,
} from './types';

// Track change detection, concurrent user-edit merge on latest DB records, playlist deletion cleanup, and batched persistence.

export const dropDeletedSongsFromPlaylists = async (songIds: string[]): Promise<void> => {
    try {
        await removeDeletedLocalSongsFromFoliaPlaylists(songIds);
    } catch (error) {
        console.warn('[AndroidLocalMusic] Could not remove deleted songs from playlists:', error);
    }
};

export const hasReusedTrackDiskChanges = (baseSong: LocalSong, nextSong: LocalSong): boolean => (
    baseSong.androidTreeUri !== nextSong.androidTreeUri
    || baseSong.androidDocumentUri !== nextSong.androidDocumentUri
    || baseSong.androidHasEmbeddedCover !== nextSong.androidHasEmbeddedCover
    || baseSong.fileSize !== nextSong.fileSize
    || baseSong.fileLastModified !== nextSong.fileLastModified
    || baseSong.fileSignature !== nextSong.fileSignature
    || baseSong.localCoverAssetId !== nextSong.localCoverAssetId
    || baseSong.localCoverSource !== nextSong.localCoverSource
    || Boolean(baseSong.hasLocalLyrics) !== Boolean(nextSong.hasLocalLyrics)
    || baseSong.localLyricsContent !== nextSong.localLyricsContent
    || baseSong.localLyricsFormat !== nextSong.localLyricsFormat
    || baseSong.localLyricsOrigin !== nextSong.localLyricsOrigin
    || Boolean(baseSong.hasLocalTranslationLyrics) !== Boolean(nextSong.hasLocalTranslationLyrics)
    || baseSong.localTranslationLyricsContent !== nextSong.localTranslationLyricsContent
    || baseSong.localTranslationLyricsOrigin !== nextSong.localTranslationLyricsOrigin
);

/** Merges disk-side updates for a reused track onto the latest DB record while preserving user edits. */
export const mergeReusedTrackWithLatest = (
    prepared: PreparedReusedTrack,
    baseSong: LocalSong,
): LocalSong => {
    let nextCoverAssetId: string | undefined;
    let nextCoverSource: LocalSong['localCoverSource'];
    if (prepared.hasFolderCover) {
        if (prepared.isFolderCoverUnchanged && baseSong.localCoverSource === 'folder' && baseSong.localCoverAssetId) {
            nextCoverAssetId = baseSong.localCoverAssetId;
            nextCoverSource = 'folder';
        } else if (prepared.fetchedFolderCoverAssetId) {
            nextCoverAssetId = prepared.fetchedFolderCoverAssetId;
            nextCoverSource = 'folder';
        } else if (
            prepared.isFolderCoverUnchanged
            && prepared.existingSong.localCoverSource === 'folder'
            && prepared.existingSong.localCoverAssetId
        ) {
            nextCoverAssetId = prepared.existingSong.localCoverAssetId;
            nextCoverSource = 'folder';
        } else {
            nextCoverAssetId = baseSong.localCoverSource === 'embedded' ? baseSong.localCoverAssetId : undefined;
            nextCoverSource = baseSong.localCoverSource === 'embedded' ? 'embedded' : undefined;
        }
    } else {
        nextCoverAssetId = baseSong.localCoverSource === 'embedded' ? baseSong.localCoverAssetId : undefined;
        nextCoverSource = baseSong.localCoverSource === 'embedded' ? 'embedded' : undefined;
    }

    const keepUploadedLyrics = baseSong.localLyricsOrigin === 'upload';
    const nextLocalLyrics = keepUploadedLyrics
        ? baseSong.localLyricsContent
        : (prepared.hasSidecarLyric
            ? (prepared.isLyricUnchanged
                ? (baseSong.localLyricsContent ?? prepared.sidecarLyricContent)
                : prepared.sidecarLyricContent)
            : undefined);
    const nextLocalLyricsFormat = keepUploadedLyrics
        ? baseSong.localLyricsFormat
        : (nextLocalLyrics
            ? (prepared.sidecarLyricFormat ?? (prepared.isLyricUnchanged ? baseSong.localLyricsFormat : undefined))
            : undefined);
    const nextHasLocalLyrics = keepUploadedLyrics
        ? (baseSong.hasLocalLyrics ?? Boolean(nextLocalLyrics))
        : Boolean(nextLocalLyrics);
    const nextLocalLyricsOrigin: LocalSong['localLyricsOrigin'] = keepUploadedLyrics
        ? baseSong.localLyricsOrigin
        : (nextLocalLyrics ? 'sidecar' : undefined);

    const keepUploadedTranslation = baseSong.localTranslationLyricsOrigin === 'upload';
    const nextTranslationLyrics = keepUploadedTranslation
        ? baseSong.localTranslationLyricsContent
        : (prepared.hasSidecarTranslation
            ? (prepared.isTranslationUnchanged
                ? (baseSong.localTranslationLyricsContent ?? prepared.sidecarTranslationContent)
                : prepared.sidecarTranslationContent)
            : undefined);
    const nextHasLocalTranslationLyrics = keepUploadedTranslation
        ? (baseSong.hasLocalTranslationLyrics ?? Boolean(nextTranslationLyrics))
        : Boolean(nextTranslationLyrics);
    const nextLocalTranslationLyricsOrigin: LocalSong['localTranslationLyricsOrigin'] = keepUploadedTranslation
        ? baseSong.localTranslationLyricsOrigin
        : (nextTranslationLyrics ? 'sidecar' : undefined);

    return {
        ...baseSong,
        androidTreeUri: prepared.treeUri,
        androidDocumentUri: prepared.documentUri,
        androidHasEmbeddedCover: baseSong.androidHasEmbeddedCover ?? prepared.hasEmbeddedCover,
        fileSize: prepared.fileSize,
        fileLastModified: prepared.fileLastModified,
        fileSignature: prepared.fileSignature,
        localCoverAssetId: nextCoverAssetId,
        localCoverSource: nextCoverSource,
        hasLocalLyrics: nextHasLocalLyrics,
        localLyricsContent: nextLocalLyrics,
        localLyricsFormat: nextLocalLyrics ? nextLocalLyricsFormat : undefined,
        localLyricsOrigin: nextLocalLyricsOrigin,
        hasLocalTranslationLyrics: nextHasLocalTranslationLyrics,
        localTranslationLyricsContent: nextTranslationLyrics,
        localTranslationLyricsOrigin: nextLocalTranslationLyricsOrigin,
    };
};

/** Merges a newly imported or disk-changed track onto the latest DB record while preserving user edits. */
export const mergeUpdatedTrackWithLatest = (
    prepared: PreparedUpdatedTrack,
    latestSong: LocalSong | undefined,
): LocalSong => {
    const keepUploadedLyrics = latestSong?.localLyricsOrigin === 'upload';
    const keepUploadedTranslation = latestSong?.localTranslationLyricsOrigin === 'upload';
    const localLyricsContent = keepUploadedLyrics
        ? latestSong.localLyricsContent
        : prepared.sidecarLyricContent;
    const localLyricsFormat = keepUploadedLyrics
        ? latestSong.localLyricsFormat
        : (localLyricsContent ? prepared.sidecarLyricFormat : undefined);
    const localTranslationLyricsContent = keepUploadedTranslation
        ? latestSong.localTranslationLyricsContent
        : prepared.sidecarTranslationContent;
    const titleOrigin = latestSong?.titleOrigin || 'import';

    return {
        ...latestSong,
        id: latestSong?.id || generateId(),
        fileName: prepared.track.fileName,
        filePath: prepared.track.relativePath,
        androidTreeUri: prepared.treeUri,
        androidDocumentUri: prepared.track.documentUri,
        androidHasEmbeddedCover: prepared.track.hasEmbeddedCover,
        duration: prepared.track.durationMs || latestSong?.duration || 0,
        fileSize: prepared.track.size,
        fileLastModified: prepared.track.lastModified,
        fileSignature: prepared.fileSignature,
        mimeType: prepared.track.mimeType || 'audio/*',
        bitrate: prepared.track.bitrate || latestSong?.bitrate || 0,
        addedAt: latestSong?.addedAt || Date.now(),
        title: titleOrigin === 'import' ? prepared.importedMetadata.title : latestSong?.title || prepared.importedMetadata.title,
        titleOrigin,
        importedMetadata: prepared.importedMetadata,
        onlineMetadata: latestSong?.onlineMetadata,
        trackNumber: prepared.track.trackNumber,
        discNumber: prepared.track.discNumber,
        embeddedMetadataVersion: prepared.embeddedMetadataVersion,
        localCoverAssetId: prepared.nextCoverAssetId,
        localCoverSource: prepared.nextCoverSource,
        localCoverNeedsAssetMigration: undefined,
        hasManualLyricSelection: latestSong?.hasManualLyricSelection ?? false,
        folderName: prepared.track.folderName,
        hasLocalLyrics: keepUploadedLyrics
            ? (latestSong.hasLocalLyrics ?? Boolean(localLyricsContent))
            : Boolean(localLyricsContent),
        localLyricsContent,
        localLyricsFormat: localLyricsContent ? localLyricsFormat : undefined,
        localLyricsOrigin: keepUploadedLyrics
            ? latestSong.localLyricsOrigin
            : (localLyricsContent ? 'sidecar' : undefined),
        hasLocalTranslationLyrics: keepUploadedTranslation
            ? (latestSong.hasLocalTranslationLyrics ?? Boolean(localTranslationLyricsContent))
            : Boolean(localTranslationLyricsContent),
        localTranslationLyricsContent,
        localTranslationLyricsOrigin: keepUploadedTranslation
            ? latestSong.localTranslationLyricsOrigin
            : (localTranslationLyricsContent ? 'sidecar' : undefined),
        matchedLyrics: latestSong?.matchedLyrics,
        matchedIsPureMusic: latestSong?.matchedIsPureMusic,
        markedPureMusic: latestSong?.markedPureMusic,
        matchedLyricsSongId: latestSong?.matchedLyricsSongId,
        matchedLyricsSource: latestSong?.matchedLyricsSource,
        matchedLyricsProviderPlatform: latestSong?.matchedLyricsProviderPlatform,
        noAutoMatch: latestSong?.noAutoMatch,
        lyricsSource: latestSong?.lyricsSource,
        useOnlineCover: latestSong?.useOnlineCover,
    };
};

/** Re-reads latest DB records by ID, reconciles prepared tracks, persists in batches, and prunes stale embedded covers. */
export const reconcileAndPersistPreparedTracks = async (
    keptUnreadableSongs: readonly LocalSong[],
    preparedTracks: readonly (PreparedAndroidTrack | null)[],
    onUpdatedExistingTrack?: (songId: string) => void,
): Promise<LocalSong[]> => {
    const candidateSongIds = new Set<string>();
    for (const song of keptUnreadableSongs) {
        candidateSongIds.add(song.id);
    }
    for (const prepared of preparedTracks) {
        if (prepared?.existingSong) {
            candidateSongIds.add(prepared.existingSong.id);
        }
    }
    const latestSongs = candidateSongIds.size > 0
        ? await getLocalSongsByIds(Array.from(candidateSongIds))
        : [];
    const latestSongsById = new Map(latestSongs.map(song => [song.id, song]));
    const staleEmbeddedCoverAssetIds = new Set<string>();
    const songsToPersist: LocalSong[] = [];
    const finalSongs: LocalSong[] = keptUnreadableSongs.map(song => latestSongsById.get(song.id) ?? song);

    for (const prepared of preparedTracks) {
        if (!prepared) continue;
        if (prepared.kind === 'reused') {
            const latestSong = latestSongsById.get(prepared.existingSong.id) ?? prepared.existingSong;
            const mergedSong = mergeReusedTrackWithLatest(prepared, latestSong);
            if (hasReusedTrackDiskChanges(latestSong, mergedSong)) {
                songsToPersist.push(mergedSong);
                finalSongs.push(mergedSong);
            } else {
                finalSongs.push(latestSong);
            }
            continue;
        }

        const latestSong = prepared.existingSong
            ? (latestSongsById.get(prepared.existingSong.id) ?? prepared.existingSong)
            : undefined;
        if (prepared.existingSong) {
            onUpdatedExistingTrack?.(prepared.existingSong.id);
        }
        for (const previous of [prepared.existingSong, latestSong]) {
            if (
                previous
                && previous.localCoverSource === 'embedded'
                && previous.localCoverAssetId
                && previous.localCoverAssetId !== prepared.nextCoverAssetId
            ) {
                staleEmbeddedCoverAssetIds.add(previous.localCoverAssetId);
            }
        }
        const mergedSong = mergeUpdatedTrackWithLatest(prepared, latestSong);
        songsToPersist.push(mergedSong);
        finalSongs.push(mergedSong);
    }

    for (let i = 0; i < songsToPersist.length; i += SAVE_SONGS_BATCH_SIZE) {
        await saveLocalSongs(songsToPersist.slice(i, i + SAVE_SONGS_BATCH_SIZE));
    }
    if (staleEmbeddedCoverAssetIds.size > 0) {
        await deleteUnreferencedLocalCoverAssets(Array.from(staleEmbeddedCoverAssetIds));
    }

    return finalSongs;
};
