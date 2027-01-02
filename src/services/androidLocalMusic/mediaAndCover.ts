import i18n from '../../i18n/config';
import type { LocalSong } from '../../types';
import {
    ANDROID_EXTERNAL_AUDIO_TREE_URI,
    buildAndroidLocalMediaUrl,
    getAndroidNativePlugin,
} from '../../platform/runtime';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import { getLocalSong, saveLocalSong } from '../db';
import { updateExternalAudioSong } from '../externalAudioRegistry';
import { runLocalFolderMutation } from '../localLibraryFolderIgnore';
import { resolveLocalSongRootFolderName } from '../localMusic/pathAndSnapshot';
import { fetchAndPrepareAndroidEmbeddedCover } from './snapshotAndAssets';

// Playback proxy URL resolution, audio Blob fetching, and lazy embedded cover asset loading for Android songs.

const embeddedCoverMissingCache = new Map<string, string>();
const inFlightEmbeddedCoverRequests = new Map<string, Promise<LocalSong>>();

export const clearEmbeddedCoverMissingCache = (songId: string): void => {
    embeddedCoverMissingCache.delete(songId);
};

/** Resolves a same-origin streaming URL for an Android SAF local song or session-authorized external audio URI. */
export const resolveAndroidLocalAudioUrl = async (song: LocalSong): Promise<string | null> => {
    if (!song.androidTreeUri || !song.androidDocumentUri) return null;
    if (song.androidTreeUri === ANDROID_EXTERNAL_AUDIO_TREE_URI) {
        return buildAndroidLocalMediaUrl(song.androidTreeUri, song.androidDocumentUri, 'audio');
    }
    const plugin = getAndroidNativePlugin();
    if (plugin && typeof plugin.checkLocalDirectoryPermission === 'function') {
        try {
            const permission = await plugin.checkLocalDirectoryPermission({ treeUri: song.androidTreeUri });
            if (!permission.granted || !permission.readable) {
                const folder = resolveLocalSongRootFolderName(song) || song.folderName || '';
                setStatusMessage({
                    type: 'error',
                    text: i18n.t('localMusic.androidPermissionRevoked', { folder }),
                });
                return null;
            }
        } catch (error) {
            console.warn('[AndroidLocalMusic] Failed to check SAF permission before playback:', error);
            return null;
        }
    }
    return buildAndroidLocalMediaUrl(song.androidTreeUri, song.androidDocumentUri, 'audio');
};

/** Fetches the raw audio Blob for an Android SAF song via the same-origin streaming proxy. */
export const fetchAndroidLocalSongBlob = async (song: LocalSong): Promise<Blob | null> => {
    const url = await resolveAndroidLocalAudioUrl(song);
    if (!url) return null;
    try {
        const response = await fetch(url);
        if (!response.ok) return null;
        return await response.blob();
    } catch (error) {
        console.warn(`[AndroidLocalMusic] Failed to fetch audio blob for ${song.id}:`, error);
        return null;
    }
};

const applyMissingExternalEmbeddedCover = (song: LocalSong): LocalSong => {
    const updatedSong: LocalSong = {
        ...song,
        androidHasEmbeddedCover: false,
    };
    Object.assign(song, updatedSong);
    return updatedSong;
};

const persistMissingSafEmbeddedCover = async (song: LocalSong, revision: string): Promise<LocalSong> => (
    runLocalFolderMutation(async () => {
        const latestSong = await getLocalSong(song.id);
        if (!latestSong) {
            return song;
        }
        const latestRevision = `${latestSong.fileSize}:${latestSong.fileLastModified ?? 0}`;
        if (latestRevision !== revision || latestSong.androidHasEmbeddedCover !== undefined) {
            return latestSong;
        }
        const updatedSong: LocalSong = {
            ...latestSong,
            androidHasEmbeddedCover: false,
        };
        await saveLocalSong(updatedSong);
        Object.assign(song, updatedSong);
        return updatedSong;
    })
);

const applyPreparedExternalEmbeddedCover = (song: LocalSong, assetId: string): LocalSong => {
    const updatedSong: LocalSong = {
        ...song,
        androidHasEmbeddedCover: true,
        localCoverAssetId: assetId,
        localCoverSource: 'embedded',
    };
    Object.assign(song, updatedSong);
    updateExternalAudioSong(updatedSong);
    return updatedSong;
};

const persistPreparedSafEmbeddedCover = async (song: LocalSong, assetId: string): Promise<LocalSong> => (
    runLocalFolderMutation(async () => {
        const latestSong = await getLocalSong(song.id);
        if (!latestSong) {
            return song;
        }
        const updatedSong: LocalSong = {
            ...latestSong,
            androidHasEmbeddedCover: true,
            localCoverAssetId: assetId,
            localCoverSource: 'embedded',
        };
        await saveLocalSong(updatedSong);
        Object.assign(song, updatedSong);
        return updatedSong;
    })
);

const probeAndApplyEmbeddedCover = async (
    song: LocalSong,
    treeUri: string,
    documentUri: string,
    revision: string,
    isExternalAudio: boolean,
): Promise<LocalSong> => {
    const { prepared, definitivelyMissing } = await fetchAndPrepareAndroidEmbeddedCover(treeUri, documentUri);
    if (!prepared?.assetId) {
        if (!definitivelyMissing) {
            return song;
        }
        embeddedCoverMissingCache.set(song.id, revision);
        if (song.androidHasEmbeddedCover !== undefined) {
            return song;
        }
        return isExternalAudio
            ? applyMissingExternalEmbeddedCover(song)
            : persistMissingSafEmbeddedCover(song, revision);
    }

    embeddedCoverMissingCache.delete(song.id);
    return isExternalAudio
        ? applyPreparedExternalEmbeddedCover(song, prepared.assetId)
        : persistPreparedSafEmbeddedCover(song, prepared.assetId);
};

/** Lazily fetches embedded cover art for an Android SAF or staged external audio song via `/__folia_local_media?kind=embeddedCover`. */
export const ensureAndroidLocalSongCoverAsset = async (song: LocalSong): Promise<LocalSong> => {
    const treeUri = song.androidTreeUri;
    const documentUri = song.androidDocumentUri;
    if (!treeUri || !documentUri || song.androidHasEmbeddedCover === false) {
        return song;
    }
    const isExternalAudio = treeUri === ANDROID_EXTERNAL_AUDIO_TREE_URI;
    const revision = `${song.fileSize}:${song.fileLastModified ?? 0}`;
    if (embeddedCoverMissingCache.get(song.id) === revision) {
        return song;
    }
    const existingRequest = inFlightEmbeddedCoverRequests.get(song.id);
    if (existingRequest) {
        const resolved = await existingRequest;
        if (resolved !== song) {
            if (resolved.localCoverSource === 'embedded' && resolved.localCoverAssetId) {
                Object.assign(song, resolved);
            } else if (resolved.androidHasEmbeddedCover === false && song.androidHasEmbeddedCover === undefined) {
                song.androidHasEmbeddedCover = false;
            }
        }
        return resolved;
    }

    const request = probeAndApplyEmbeddedCover(song, treeUri, documentUri, revision, isExternalAudio);
    inFlightEmbeddedCoverRequests.set(song.id, request);
    try {
        return await request;
    } finally {
        if (inFlightEmbeddedCoverRequests.get(song.id) === request) {
            inFlightEmbeddedCoverRequests.delete(song.id);
        }
    }
};
