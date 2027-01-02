import type { LocalLibrarySnapshot, LocalSong } from '../../types';
import type {
    AndroidLocalScanResult,
    AndroidScannedAudioTrack,
    AndroidScannedLyricRecord,
} from '../../platform/runtime';
import { buildImportedMetadataSnapshot } from '../../utils/localSongMetadata';
import type { LocalLyricFileFormat } from '../../utils/lyrics/localLyricFormatOrder';
import type { PreparedLocalCoverBlob } from '../localCoverAssetService';
import { buildFileSignature, getAudioBasePath } from '../localMusic/pathAndSnapshot';
import {
    createConcurrencyLimiter,
    fetchAndPrepareAndroidCover,
    fetchAndroidSidecarLyric,
    indexFolderCovers,
    indexPreviousSnapshotSignatures,
    indexSidecarLyrics,
} from './snapshotAndAssets';
import {
    MAX_PROXY_FETCH_CONCURRENCY,
    type AndroidLocalImportHooks,
    type IndexedFolderCover,
    type IndexedSidecarLyric,
    type IndexedSidecarTranslation,
    type PreparedAndroidTrack,
    type PreparedReusedTrack,
    type PreparedUpdatedTrack,
    type PreviousSnapshotSignatures,
} from './types';

// Scanned track preparation and concurrency-limited proxy resolution of folder covers and sidecar lyrics.

interface TrackAssetResolvers {
    resolveFolderCover: (folderName: string) => Promise<PreparedLocalCoverBlob | undefined>;
    resolveSidecarLyric: (record: AndroidScannedLyricRecord) => Promise<string | undefined>;
}

const prepareReusedTrack = async (
    track: AndroidScannedAudioTrack,
    existingSong: LocalSong,
    treeUri: string,
    signature: string,
    basePath: string,
    folderCoverEntry: IndexedFolderCover | undefined,
    isFolderCoverUnchanged: boolean,
    sidecarLyric: IndexedSidecarLyric | undefined,
    sidecarTranslation: IndexedSidecarTranslation | undefined,
    previousSignatures: PreviousSnapshotSignatures,
    resolvers: TrackAssetResolvers,
): Promise<PreparedReusedTrack> => {
    const keepUploadedLyrics = existingSong.localLyricsOrigin === 'upload';
    const keepUploadedTranslation = existingSong.localTranslationLyricsOrigin === 'upload';

    let fetchedFolderCoverAssetId: string | undefined;
    if (
        folderCoverEntry
        && !(isFolderCoverUnchanged && existingSong.localCoverSource === 'folder' && existingSong.localCoverAssetId)
    ) {
        fetchedFolderCoverAssetId = (await resolvers.resolveFolderCover(track.folderName))?.assetId;
    }

    const isLyricUnchanged = Boolean(
        !keepUploadedLyrics
        && sidecarLyric
        && existingSong.localLyricsContent
        && previousSignatures.lyricSignatures.get(basePath) === sidecarLyric.signature,
    );
    const sidecarLyricContent = !keepUploadedLyrics && sidecarLyric
        ? (isLyricUnchanged
            ? existingSong.localLyricsContent
            : await resolvers.resolveSidecarLyric(sidecarLyric.record))
        : undefined;

    const isTranslationUnchanged = Boolean(
        !keepUploadedTranslation
        && sidecarTranslation
        && existingSong.localTranslationLyricsContent
        && previousSignatures.translationSignatures.get(basePath) === sidecarTranslation.signature,
    );
    const sidecarTranslationContent = !keepUploadedTranslation && sidecarTranslation
        ? (isTranslationUnchanged
            ? existingSong.localTranslationLyricsContent
            : await resolvers.resolveSidecarLyric(sidecarTranslation.record))
        : undefined;

    return {
        kind: 'reused',
        existingSong,
        treeUri,
        documentUri: track.documentUri,
        hasEmbeddedCover: track.hasEmbeddedCover,
        fileSize: track.size,
        fileLastModified: track.lastModified,
        fileSignature: signature,
        hasFolderCover: Boolean(folderCoverEntry),
        isFolderCoverUnchanged,
        fetchedFolderCoverAssetId,
        hasSidecarLyric: Boolean(sidecarLyric),
        isLyricUnchanged,
        sidecarLyricContent,
        sidecarLyricFormat: sidecarLyric?.format,
        hasSidecarTranslation: Boolean(sidecarTranslation),
        isTranslationUnchanged,
        sidecarTranslationContent,
    };
};

const prepareUpdatedTrack = async (
    track: AndroidScannedAudioTrack,
    existingSong: LocalSong | undefined,
    treeUri: string,
    signature: string,
    folderCoverEntry: IndexedFolderCover | undefined,
    isFolderCoverUnchanged: boolean,
    existingFolderCoverAssetByFolder: ReadonlyMap<string, string>,
    sidecarLyric: IndexedSidecarLyric | undefined,
    sidecarTranslation: IndexedSidecarTranslation | undefined,
    hooks: AndroidLocalImportHooks,
    resolvers: TrackAssetResolvers,
): Promise<PreparedUpdatedTrack> => {
    const keepUploadedLyrics = existingSong?.localLyricsOrigin === 'upload';
    const keepUploadedTranslation = existingSong?.localTranslationLyricsOrigin === 'upload';
    const reusedFolderAssetId = isFolderCoverUnchanged
        ? existingFolderCoverAssetByFolder.get(track.folderName)
        : undefined;
    const folderCover = folderCoverEntry && !reusedFolderAssetId
        ? await resolvers.resolveFolderCover(track.folderName)
        : undefined;
    const resolvedFolderCoverAssetId = reusedFolderAssetId ?? folderCover?.assetId;
    const filenameFallback = hooks.extractMetadataFromFilename(track.fileName);
    const importedMetadata = buildImportedMetadataSnapshot({
        fileName: track.fileName,
        embeddedTitle: track.title,
        fallbackTitle: filenameFallback.title,
        embeddedArtist: track.artist || track.albumArtist,
        fallbackArtist: filenameFallback.artist,
        embeddedAlbum: track.album,
    });

    return {
        kind: 'updated',
        existingSong,
        track,
        treeUri,
        fileSignature: signature,
        importedMetadata,
        embeddedMetadataVersion: hooks.embeddedMetadataVersion,
        nextCoverAssetId: resolvedFolderCoverAssetId,
        nextCoverSource: resolvedFolderCoverAssetId ? 'folder' : undefined,
        sidecarLyricContent: keepUploadedLyrics || !sidecarLyric
            ? undefined
            : await resolvers.resolveSidecarLyric(sidecarLyric.record),
        sidecarLyricFormat: sidecarLyric?.format,
        sidecarTranslationContent: keepUploadedTranslation || !sidecarTranslation
            ? undefined
            : await resolvers.resolveSidecarLyric(sidecarTranslation.record),
    };
};

/** Prepares reused and updated track payloads with concurrency-limited proxy fetches for folder covers and sidecar lyrics. */
export const prepareScannedTracks = async (
    treeUri: string,
    scanResult: AndroidLocalScanResult,
    existingRootSongs: readonly LocalSong[],
    existingSongsByPath: ReadonlyMap<string, LocalSong>,
    keptUnreadableSongIds: ReadonlySet<string>,
    previousSnapshot: LocalLibrarySnapshot | null,
    lyricFormatOrder: readonly LocalLyricFileFormat[],
    hooks: AndroidLocalImportHooks,
): Promise<Array<PreparedAndroidTrack | null>> => {
    const { lyricMap, translationMap } = indexSidecarLyrics(scanResult.lyrics, lyricFormatOrder);
    const coverMap = indexFolderCovers(scanResult.covers);
    const previousSignatures = indexPreviousSnapshotSignatures(previousSnapshot, lyricFormatOrder);
    const limitProxyFetch = createConcurrencyLimiter(MAX_PROXY_FETCH_CONCURRENCY);
    const coverPromiseCache = new Map<string, Promise<PreparedLocalCoverBlob | undefined>>();
    const lyricPromiseCache = new Map<string, Promise<string | undefined>>();

    const existingFolderCoverAssetByFolder = new Map<string, string>();
    for (const song of existingRootSongs) {
        if (
            song.folderName
            && song.localCoverSource === 'folder'
            && song.localCoverAssetId
            && !existingFolderCoverAssetByFolder.has(song.folderName)
        ) {
            existingFolderCoverAssetByFolder.set(song.folderName, song.localCoverAssetId);
        }
    }

    const resolvers: TrackAssetResolvers = {
        resolveFolderCover: (folderName) => {
            const entry = coverMap.get(folderName);
            if (!entry) return Promise.resolve(undefined);
            let pending = coverPromiseCache.get(folderName);
            if (!pending) {
                pending = limitProxyFetch(() => fetchAndPrepareAndroidCover(treeUri, entry.cover.documentUri, 'cover'));
                coverPromiseCache.set(folderName, pending);
            }
            return pending;
        },
        resolveSidecarLyric: (record) => {
            if (typeof record.content === 'string') {
                return Promise.resolve(record.content.length > 0 ? record.content : undefined);
            }
            const docUri = record.documentUri;
            if (!docUri) return Promise.resolve(undefined);
            let pending = lyricPromiseCache.get(docUri);
            if (!pending) {
                pending = limitProxyFetch(() => fetchAndroidSidecarLyric(treeUri, docUri));
                lyricPromiseCache.set(docUri, pending);
            }
            return pending;
        },
    };

    return Promise.all(scanResult.audioTracks.map(async (track): Promise<PreparedAndroidTrack | null> => {
        const existingSong = existingSongsByPath.get(track.relativePath);
        if (existingSong && keptUnreadableSongIds.has(existingSong.id)) return null;

        const signature = buildFileSignature(track.relativePath, track.size, track.lastModified);
        const basePath = getAudioBasePath(track.relativePath);
        const sidecarLyric = lyricMap.get(basePath);
        const sidecarTranslation = translationMap.get(basePath);
        const folderCoverEntry = coverMap.get(track.folderName);
        const isFolderCoverUnchanged = Boolean(
            folderCoverEntry && previousSignatures.coverSignatures.get(track.folderName) === folderCoverEntry.signature,
        );

        if (track.reused && existingSong) {
            return prepareReusedTrack(
                track,
                existingSong,
                treeUri,
                signature,
                basePath,
                folderCoverEntry,
                isFolderCoverUnchanged,
                sidecarLyric,
                sidecarTranslation,
                previousSignatures,
                resolvers,
            );
        }

        return prepareUpdatedTrack(
            track,
            existingSong,
            treeUri,
            signature,
            folderCoverEntry,
            isFolderCoverUnchanged,
            existingFolderCoverAssetByFolder,
            sidecarLyric,
            sidecarTranslation,
            hooks,
            resolvers,
        );
    }));
};
