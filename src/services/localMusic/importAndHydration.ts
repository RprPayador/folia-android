import type { LocalSong } from '../../types';
import {
    deleteLocalSongs as dbDeleteLocalSongs,
    getDirHandles,
    getLocalLibrarySnapshot,
    getLocalSongs,
    saveDirHandles,
    saveLocalLibrarySnapshot,
    saveLocalSongs,
} from '../db';
import { removeDeletedLocalSongsFromFoliaPlaylists } from '../foliaPlaylist/foliaPlaylistService';
import { createSafeObjectUrl } from '../../utils/blobGuards';
import { repairFlacMetadata } from '../../utils/flacMetadataRepair';
import type { ExplicitFileTimedLyricFormat } from '../../utils/lyrics/formatDetection';
import { buildImportedMetadataSnapshot } from '../../utils/localSongMetadata';
import {
    prepareLocalCoverBlob,
    stageLocalCoverAsset,
    type PreparedLocalCoverBlob,
} from '../localCoverAssetService';
import { useLyricSettingsStore } from '../../stores/useLyricSettingsStore';
import { readLyricFile } from '../../utils/lyrics/lyricFileDecoding';
import { isLocalFolderIgnored, runLocalFolderMutation } from '../localLibraryFolderIgnore';
import { hasAndroidLocalLibraryBridge } from '../../utils/androidRuntime';
import {
    importAndroidLocalFolder,
    type AndroidLocalImportHooks,
} from '../androidLocalMusicBridge';
import {
    buildFileSignature,
    collectImportDiffPlan,
    EMBEDDED_METADATA_VERSION,
    extractMetadataFromFilename,
    formatImportDuration,
    generateId,
    getAudioBasePath,
    HYDRATION_BATCH_SIZE,
    HYDRATION_REFRESH_EVERY,
    IMPORT_CONCURRENCY,
    isAudioFile,
    LocalFolderAccessLostError,
    LocalFolderUnavailableError,
    mapWithConcurrency,
    notifyLocalMusicScanProgress,
    notifyLocalMusicUpdated,
    PickedFolderMismatchError,
    relativePathInRoot,
    resolveLocalSongRootFolderName,
    type FileEntryForImport,
    type LocalLyricFileCandidate,
} from './pathAndSnapshot';
import {
    clearLostRoot,
    deleteSongFileHandle,
    extractEmbeddedMetadata,
    findImportedRootForHandle,
    getImportDirectoryHandle,
    getRemovedRootGeneration,
    getSongFileHandle,
    isLostRoot,
    resolveFileHandleFromDirHandle,
    setSongFileHandle,
    type EmbeddedMetadata,
} from './handleAndCover';

// Song construction, background embedded-metadata hydration, Android import hooks, and folder import orchestration.

interface ImportPreparationMetrics {
    getFileMs: number;
    lyricReadMs: number;
    coverReadMs: number;
    parseMetadataMs: number;
    durationFallbackMs: number;
    usedDurationFallback: boolean;
}

// 歌曲已经删了，歌单里的残留 id 下次读歌单时也会被修掉：清理失败只记一行，不打断后面的收尾。
export async function dropDeletedSongsFromPlaylists(songIds: string[]): Promise<void> {
    try {
        await removeDeletedLocalSongsFromFoliaPlaylists(songIds);
    } catch (error) {
        console.warn('[LocalMusic] Could not remove deleted songs from playlists', error);
    }
}

// Get audio duration from file
export async function getAudioDuration(file: File): Promise<number> {
    const playbackInput = await repairFlacMetadata(file, true);
    return new Promise((resolve) => {
        const audio = new Audio();
        const url = createSafeObjectUrl(playbackInput);
        if (!url) {
            resolve(0);
            return;
        }

        audio.addEventListener('loadedmetadata', () => {
            const duration = audio.duration * 1000; // Convert to milliseconds
            URL.revokeObjectURL(url);
            resolve(duration);
        });

        audio.addEventListener('error', () => {
            URL.revokeObjectURL(url);
            resolve(0); // Default duration on error
        });

        audio.src = url;
    });
}

async function buildImportedSong(
    entry: FileEntryForImport,
    lrcMap: Map<string, LocalLyricFileCandidate>,
    tlrcMap: Map<string, File>,
    coverMap: Map<string, File>,
    coverBlobCache: Map<string, Promise<PreparedLocalCoverBlob | undefined>>,
    includeEmbeddedMetadata = true,
    existingSong?: LocalSong,
): Promise<{ song: LocalSong | null; metrics: ImportPreparationMetrics; }> {
    const fileHandle = entry.handle;
    const file = entry.file;
    const getFileMs = 0;

    if (!isAudioFile(file)) {
        return {
            song: null,
            metrics: {
                getFileMs,
                lyricReadMs: 0,
                coverReadMs: 0,
                parseMetadataMs: 0,
                durationFallbackMs: 0,
                usedDurationFallback: false,
            },
        };
    }

    const metadata = extractMetadataFromFilename(file.name);
    const baseName = getAudioBasePath(entry.relativePath);

    let localLyricsContent: string | undefined;
    let localLyricsFormat: ExplicitFileTimedLyricFormat | undefined;
    let localTranslationLyricsContent: string | undefined;
    const lyricReadStartedAt = performance.now();
    // Uploaded lyrics survive rescans (including a format order change) until a sidecar lyric of
    // this track changes on disk: whichever explicit action is newer wins.
    const keepUploadedLyrics = existingSong?.localLyricsOrigin === 'upload' && !entry.sidecarLyricFilesChanged;
    const keepUploadedTranslation = existingSong?.localTranslationLyricsOrigin === 'upload' && !entry.sidecarLyricFilesChanged;

    const lyricCandidate = lrcMap.get(baseName);
    if (keepUploadedLyrics) {
        localLyricsContent = existingSong.localLyricsContent;
        localLyricsFormat = existingSong.localLyricsFormat;
    } else if (lyricCandidate) {
        try {
            localLyricsContent = await readLyricFile(lyricCandidate.file);
            localLyricsFormat = lyricCandidate.format;
        } catch (e) {
            console.error(`[LocalMusic] Failed to read local lyric for ${file.name}`, e);
        }
    }

    const translationLyricFile = tlrcMap.get(baseName);
    if (keepUploadedTranslation) {
        localTranslationLyricsContent = existingSong.localTranslationLyricsContent;
    } else if (translationLyricFile) {
        try {
            localTranslationLyricsContent = await readLyricFile(translationLyricFile);
        } catch (e) {
            console.error(`[LocalMusic] Failed to read local translation lyric for ${file.name}`, e);
        }
    }
    const lyricReadMs = performance.now() - lyricReadStartedAt;

    let folderCover: PreparedLocalCoverBlob | undefined;
    const coverReadStartedAt = performance.now();
    const coverFile = coverMap.get(entry.folderName);
    if (coverFile) {
        let cachedCoverPromise = coverBlobCache.get(entry.folderName);
        if (!cachedCoverPromise) {
            cachedCoverPromise = (async () => {
                try {
                    return (await prepareLocalCoverBlob(coverFile)) || undefined;
                } catch (error) {
                    console.warn(`[LocalMusic] Failed to read folder cover for ${entry.folderName}:`, error);
                    return undefined;
                }
            })();
            coverBlobCache.set(entry.folderName, cachedCoverPromise);
        }
        folderCover = await cachedCoverPromise;
    }
    const coverReadMs = performance.now() - coverReadStartedAt;

    let embeddedMetadata: EmbeddedMetadata = {};
    let parseMetadataMs = 0;
    if (includeEmbeddedMetadata) {
        const parseMetadataStartedAt = performance.now();

        try {
            embeddedMetadata = await extractEmbeddedMetadata(file, false);
        } catch (e) {
            console.warn(`[LocalMusic] Failed to parse metadata for ${file.name}:`, e);
        }
        parseMetadataMs = performance.now() - parseMetadataStartedAt;
    }

    let durationFallbackMs = 0;
    let usedDurationFallback = false;
    let duration = embeddedMetadata.duration || 0;
    if (includeEmbeddedMetadata && !duration) {
        usedDurationFallback = true;
        const durationFallbackStartedAt = performance.now();
        duration = await getAudioDuration(file);
        durationFallbackMs = performance.now() - durationFallbackStartedAt;
    }

    const songId = existingSong?.id || generateId();
    const importedMetadata = buildImportedMetadataSnapshot({
        fileName: file.name,
        embeddedTitle: embeddedMetadata.title,
        fallbackTitle: metadata.title,
        embeddedArtist: embeddedMetadata.artist,
        embeddedArtists: embeddedMetadata.artists,
        fallbackArtist: metadata.artist,
        embeddedAlbum: embeddedMetadata.album,
    });
    const titleOrigin = existingSong?.titleOrigin || 'import';
    const localSong: LocalSong = {
        ...existingSong,
        id: songId,
        fileName: file.name,
        filePath: entry.relativePath,
        duration,
        fileSize: file.size,
        fileLastModified: file.lastModified,
        fileSignature: buildFileSignature(entry.relativePath, file.size, file.lastModified),
        mimeType: file.type,
        bitrate: embeddedMetadata.bitrate || 0,
        addedAt: existingSong?.addedAt || Date.now(),
        title: titleOrigin === 'import' ? importedMetadata.title : existingSong?.title || importedMetadata.title,
        titleOrigin,
        importedMetadata,
        onlineMetadata: existingSong?.onlineMetadata,
        trackNumber: embeddedMetadata.trackNumber,
        discNumber: embeddedMetadata.discNumber,
        localCoverAssetId: folderCover?.assetId,
        localCoverSource: folderCover ? 'folder' : undefined,
        localCoverNeedsAssetMigration: folderCover && !folderCover.assetId ? true : undefined,
        hasManualLyricSelection: existingSong?.hasManualLyricSelection ?? false,
        folderName: entry.folderName,
        hasLocalLyrics: !!localLyricsContent,
        localLyricsContent,
        localLyricsFormat: localLyricsContent ? localLyricsFormat : undefined,
        localLyricsOrigin: localLyricsContent ? (keepUploadedLyrics ? 'upload' : 'sidecar') : undefined,
        hasLocalTranslationLyrics: !!localTranslationLyricsContent,
        localTranslationLyricsContent,
        localTranslationLyricsOrigin: localTranslationLyricsContent ? (keepUploadedTranslation ? 'upload' : 'sidecar') : undefined,
        hasEmbeddedLyrics: !!embeddedMetadata.lyrics,
        embeddedLyricsContent: embeddedMetadata.lyrics,
        hasEmbeddedTranslationLyrics: !!embeddedMetadata.translationLyrics,
        embeddedTranslationLyricsContent: embeddedMetadata.translationLyrics,
        replayGain: embeddedMetadata.replayGain,
        replayGainTrackGain: embeddedMetadata.replayGainTrackGain,
        replayGainTrackPeak: embeddedMetadata.replayGainTrackPeak,
        replayGainAlbumGain: embeddedMetadata.replayGainAlbumGain,
        replayGainAlbumPeak: embeddedMetadata.replayGainAlbumPeak,
        matchedLyrics: existingSong?.matchedLyrics,
        matchedIsPureMusic: existingSong?.matchedIsPureMusic,
        markedPureMusic: existingSong?.markedPureMusic,
        matchedLyricsSongId: existingSong?.matchedLyricsSongId,
        matchedLyricsSource: existingSong?.matchedLyricsSource,
        matchedLyricsProviderPlatform: existingSong?.matchedLyricsProviderPlatform,
        noAutoMatch: existingSong?.noAutoMatch,
        lyricsSource: existingSong?.lyricsSource,
        useOnlineCover: existingSong?.useOnlineCover,
    };

    setSongFileHandle(songId, fileHandle);
    localSong.fileHandle = fileHandle;

    return {
        song: localSong,
        metrics: {
            getFileMs,
            lyricReadMs,
            coverReadMs,
            parseMetadataMs,
            durationFallbackMs,
            usedDurationFallback,
        },
    };
}

async function hydrateSongMetadata(song: LocalSong): Promise<LocalSong> {
    const fileHandle = getSongFileHandle(song.id) || song.fileHandle;
    if (!fileHandle) {
        return song;
    }

    try {
        const file = await fileHandle.getFile();
        const includeCover = song.localCoverSource !== 'folder';
        let embeddedMetadata: EmbeddedMetadata;
        let coverHydrationFailed = false;

        try {
            embeddedMetadata = await extractEmbeddedMetadata(file, includeCover);
        } catch (coverError) {
            if (!includeCover) throw coverError;
            coverHydrationFailed = true;
            console.warn(`[LocalMusic][Import] Cover-aware metadata parsing failed for ${song.fileName}; retrying without covers.`, coverError);
            embeddedMetadata = await extractEmbeddedMetadata(file, false);
        }

        song.duration = embeddedMetadata.duration || song.duration || 0;
        song.fileSize = file.size;
        // Kept in step with fileSize: buildLocalSourceRevision reads both, so refreshing only one
        // makes every cached playback representation look stale and re-transcode on each play.
        song.fileLastModified = file.lastModified;
        song.mimeType = file.type;
        song.bitrate = embeddedMetadata.bitrate || song.bitrate || 0;
        const filenameMetadata = extractMetadataFromFilename(file.name);
        song.importedMetadata = buildImportedMetadataSnapshot({
            fileName: file.name,
            embeddedTitle: embeddedMetadata.title,
            fallbackTitle: filenameMetadata.title,
            embeddedArtist: embeddedMetadata.artist,
            embeddedArtists: embeddedMetadata.artists,
            fallbackArtist: filenameMetadata.artist,
            embeddedAlbum: embeddedMetadata.album,
        });
        if (song.titleOrigin === 'import') song.title = song.importedMetadata.title;
        song.trackNumber = embeddedMetadata.trackNumber;
        song.discNumber = embeddedMetadata.discNumber;
        song.embeddedMetadataVersion = EMBEDDED_METADATA_VERSION;
        song.hasEmbeddedLyrics = !!embeddedMetadata.lyrics;
        song.embeddedLyricsContent = embeddedMetadata.lyrics;
        song.hasEmbeddedTranslationLyrics = !!embeddedMetadata.translationLyrics;
        song.embeddedTranslationLyricsContent = embeddedMetadata.translationLyrics;
        song.replayGain = embeddedMetadata.replayGain;
        song.replayGainTrackGain = embeddedMetadata.replayGainTrackGain;
        song.replayGainTrackPeak = embeddedMetadata.replayGainTrackPeak;
        song.replayGainAlbumGain = embeddedMetadata.replayGainAlbumGain;
        song.replayGainAlbumPeak = embeddedMetadata.replayGainAlbumPeak;
        if (includeCover) {
            stageLocalCoverAsset(embeddedMetadata.coverAssetId, embeddedMetadata.cover);
            song.localCoverAssetId = embeddedMetadata.coverAssetId;
            song.localCoverSource = embeddedMetadata.cover ? 'embedded' : undefined;
            song.localCoverNeedsAssetMigration = coverHydrationFailed ? true : undefined;
        }
    } catch (error) {
        console.warn(`[LocalMusic][Import] Failed to hydrate metadata for ${song.fileName}:`, error);
    }

    return song;
}

async function hydrateImportedSongsInBackground(rootFolderName: string, songs: LocalSong[]) {
    const rootGeneration = getRemovedRootGeneration(rootFolderName);
    const hydrationStartedAt = performance.now();
    const pendingBatch: LocalSong[] = [];
    let savedCount = 0;
    let nextIndex = 0;
    const flushState: { inFlight: Promise<void> | null } = { inFlight: null };

    notifyLocalMusicScanProgress({
        active: true,
        folderName: rootFolderName,
        totalSongs: songs.length,
        completedSongs: 0,
    });

    const flushBatch = async (forceNotify = false) => {
        while (flushState.inFlight) {
            await flushState.inFlight;
        }
        if (pendingBatch.length === 0) {
            return;
        }

        const batch = pendingBatch.splice(0, pendingBatch.length);
        const currentFlush = (async () => {
            await runLocalFolderMutation(async () => {
                if (getRemovedRootGeneration(rootFolderName) !== rootGeneration) return;
                const ignoredPaths = (await getLocalLibrarySnapshot(rootFolderName))?.ignoredFolderPaths || [];
                const visibleBatch = batch.filter(song => !isLocalFolderIgnored(song.folderName || song.filePath, ignoredPaths));
                if (visibleBatch.length > 0) await saveLocalSongs(visibleBatch);
            });
            savedCount += batch.length;
            if (forceNotify || savedCount % HYDRATION_REFRESH_EVERY === 0 || savedCount === songs.length) {
                notifyLocalMusicUpdated();
            }
            notifyLocalMusicScanProgress({
                active: true,
                folderName: rootFolderName,
                totalSongs: songs.length,
                completedSongs: savedCount,
            });
            console.log(`[LocalMusic][Import] Background metadata hydration saved ${savedCount}/${songs.length} songs for "${rootFolderName}".`);
        })();
        flushState.inFlight = currentFlush;
        try {
            await currentFlush;
        } finally {
            if (flushState.inFlight === currentFlush) {
                flushState.inFlight = null;
            }
        }
    };

    const worker = async () => {
        while (nextIndex < songs.length) {
            const currentIndex = nextIndex++;
            const hydratedSong = await hydrateSongMetadata(songs[currentIndex]);

            pendingBatch.push(hydratedSong);

            if (pendingBatch.length >= HYDRATION_BATCH_SIZE) {
                await flushBatch();
            }
        }
    };

    try {
        const workerCount = Math.min(IMPORT_CONCURRENCY, songs.length);
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
        while (pendingBatch.length > 0) {
            await flushBatch(true);
        }
        if (flushState.inFlight) {
            await flushState.inFlight;
        }
        console.log(`[LocalMusic][Import] Background metadata hydration for "${rootFolderName}" finished in ${formatImportDuration(performance.now() - hydrationStartedAt)}.`);
    } finally {
        notifyLocalMusicScanProgress({
            active: false,
            folderName: rootFolderName,
            totalSongs: songs.length,
            completedSongs: savedCount,
        });
    }
}

export function createAndroidImportHooks(): AndroidLocalImportHooks {
    return {
        embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
        extractMetadataFromFilename,
        notifyUpdated: notifyLocalMusicUpdated,
        notifyScanProgress: notifyLocalMusicScanProgress,
        createUnavailableError: (rootFolderName, reason, cause) => (
            new LocalFolderUnavailableError(rootFolderName, reason, cause ? { cause } : undefined)
        ),
        createAccessLostError: (rootFolderName) => new LocalFolderAccessLostError(rootFolderName),
    };
}

/**
 * A folder picked through plain import whose name is a lost root's (no saved handle, or a dead one this run)
 * and which holds every one of that root's songs at its path. Every one, not a sample: the listener did not
 * say this folder is that root, and putting a partial copy (a phone's "Music") in its place would delete the
 * songs it lacks from the library and from every playlist. Short of that it imports as a new root.
 */
export async function isLostRootPickedAgain(dirHandle: FileSystemDirectoryHandle): Promise<boolean> {
    const rootFolderName = dirHandle.name;
    const rootSongs = (await getLocalSongs()).filter(song => resolveLocalSongRootFolderName(song) === rootFolderName && song.filePath);
    if (rootSongs.length === 0) return false;
    const handles = await getDirHandles();
    if (rootFolderName in handles && !isLostRoot(rootFolderName)) return false;
    for (const song of rootSongs) {
        try {
            await resolveFileHandleFromDirHandle(dirHandle, relativePathInRoot(song, rootFolderName));
        } catch {
            console.log(`[LocalMusic][Import] "${dirHandle.name}" lacks some songs of its lost namesake root; importing it as a new root`);
            return false;
        }
    }
    return true;
}

// Import folder using Android SAF bridge or File System Access API (if supported)
export async function importFolder(expectedRootName?: string): Promise<LocalSong[]> {
    if (hasAndroidLocalLibraryBridge()) {
        return await runLocalFolderMutation(() => importAndroidLocalFolder(expectedRootName, createAndroidImportHooks()));
    }
    // Request access in the user gesture before waiting for other library writes.
    try {
        const dirHandle = await getImportDirectoryHandle(expectedRootName);
        if (!dirHandle) return [];
        return await runLocalFolderMutation(() => importFolderContents(dirHandle, expectedRootName));
    } catch (error) {
        if ((error as Error).name === 'AbortError') return [];
        throw error;
    }
}

/** Imports a folder the caller already holds instead of asking the picker (the dev mock song's OPFS folder). */
export async function importDirectoryHandle(dirHandle: FileSystemDirectoryHandle): Promise<LocalSong[]> {
    return await runLocalFolderMutation(() => importFolderContents(dirHandle));
}

export async function importFolderContents(
    dirHandle: FileSystemDirectoryHandle,
    expectedRootName?: string,
    options: { reauthorizing?: boolean } = {},
): Promise<LocalSong[]> {
    try {
        const importStartedAt = performance.now();

        let rootFolderName = expectedRootName || dirHandle.name;
        let isRescanningExistingRoot = Boolean(expectedRootName);
        let reauthorizing = options.reauthorizing ?? false;

        // If the picked directory is already imported, rescan the existing root instead of duplicating it.
        if (!expectedRootName) {
            const existingRootName = await findImportedRootForHandle(dirHandle);
            if (existingRootName) {
                rootFolderName = existingRootName;
                isRescanningExistingRoot = true;
                console.log(`[LocalMusic][Import] Directory "${dirHandle.name}" already imported as "${rootFolderName}", rescanning existing root.`);
            } else if (await isLostRootPickedAgain(dirHandle)) {
                // A root of the same name whose handle is lost (or was never saved), and the picked folder holds
                // its songs: put it back in place rather than importing a copy named "<name> (2)" with new ids.
                isRescanningExistingRoot = true;
                reauthorizing = true;
                console.log(`[LocalMusic][Import] Directory "${dirHandle.name}" picked again for its lost root, rescanning it in place.`);
            }
        }

        // If it's a new import (no expectedRootName), ensure the root folder name is unique
        if (!expectedRootName && !isRescanningExistingRoot) {
            const allSongs = await getLocalSongs();

            // Collect existing root folder names (the part before the first '/')
            const existingRootFolders = new Set(
                allSongs
                    .map(s => s.folderName)
                    .filter((name): name is string => Boolean(name))
                    .map(name => name.split('/')[0]),
            );

            const originalRootName = rootFolderName;
            let counter = 1;
            while (existingRootFolders.has(rootFolderName)) {
                counter++;
                rootFolderName = `${originalRootName} (${counter})`;
            }
        }

        const traversalStartedAt = performance.now();
        const allSongs = await getLocalSongs();
        const existingRootSongs = allSongs.filter(song =>
            song.folderName === rootFolderName || (song.folderName && song.folderName.startsWith(`${rootFolderName}/`)),
        );
        const previousSnapshot = await getLocalLibrarySnapshot(rootFolderName);
        const diffPlan = await collectImportDiffPlan(
            rootFolderName,
            dirHandle,
            existingRootSongs,
            previousSnapshot,
            useLyricSettingsStore.getState().localLyricFormatOrder,
            setSongFileHandle,
        );
        console.log(`[LocalMusic][Import] Traversed ${diffPlan.relevantFileCount} relevant files in ${formatImportDuration(performance.now() - traversalStartedAt)}.`);

        // 保险：这个根下原本有歌，这次却一个相关的文件都没读到、于是已有的歌全部要删——更像是挂载点还在而盘不在
        // （空的挂载目录、没连上的网络盘），不像是用户把文件全删了。放弃这次扫描：不删歌、不存快照。
        // 文件夹里有 .foliaignore 规则时不拦：那可能是用户自己把内容都忽略掉了。
        if (
            existingRootSongs.length > 0
            && diffPlan.relevantFileCount === 0
            && diffPlan.removedSongs.length === existingRootSongs.length
            && diffPlan.ignoreRuleCount === 0
        ) {
            throw new LocalFolderUnavailableError(rootFolderName, 'empty');
        }

        // A folder picked again for a lost root passed a sample of its songs, but rescanning a different folder
        // would still take most of the root for deleted - from the library and from every playlist. Refuse when
        // more than half of the root's songs would go.
        if (reauthorizing && existingRootSongs.length > 0 && diffPlan.removedSongs.length * 2 > existingRootSongs.length) {
            throw new PickedFolderMismatchError(rootFolderName, diffPlan.removedSongs.length, existingRootSongs.length);
        }

        // Save directory handle for persistence after a successful scan plan is built
        try {
            const dirHandles = await getDirHandles();
            dirHandles[rootFolderName] = dirHandle;
            const savedRoots = await saveDirHandles(dirHandles);
            if (savedRoots?.includes(rootFolderName)) {
                clearLostRoot(rootFolderName);
                console.log(`[LocalMusic] Saved directory handle for ${rootFolderName}`);
            } else {
                console.error(`[LocalMusic] Directory handle for ${rootFolderName} was not saved; its songs will need a re-import after a restart`);
            }
        } catch (e) {
            console.error('[LocalMusic] Failed to save directory handle:', e);
        }

        const lyricIndexStartedAt = performance.now();
        console.log(`[LocalMusic][Import] Indexed ${diffPlan.lrcMap.size} lyric files, ${diffPlan.tlrcMap.size} translated lyric files, and ${diffPlan.coverMap.size} folder cover files in ${formatImportDuration(performance.now() - lyricIndexStartedAt)}.`);
        console.log(`[LocalMusic][Import] Snapshot diff for "${rootFolderName}": ${diffPlan.changedEntries.length} changed/new audio files, ${diffPlan.reusedSongs.length} unchanged audio files, ${diffPlan.removedSongs.length} removed audio files.`);

        // Second pass: Process audio files with limited concurrency
        const metadataStartedAt = performance.now();
        const existingSongsByPath = new Map(existingRootSongs.map(song => [song.filePath, song]));
        const coverBlobCache = new Map<string, Promise<PreparedLocalCoverBlob | undefined>>();
        const processedSongs = await mapWithConcurrency(diffPlan.changedEntries, IMPORT_CONCURRENCY, async (entry) => {
            try {
                return await buildImportedSong(
                    entry,
                    diffPlan.lrcMap,
                    diffPlan.tlrcMap,
                    diffPlan.coverMap,
                    coverBlobCache,
                    false,
                    existingSongsByPath.get(entry.relativePath),
                );
            } catch (error) {
                console.error(`[LocalMusic][Import] Failed to import file ${entry.relativePath}:`, error);
                return {
                    song: null,
                    metrics: {
                        getFileMs: 0,
                        lyricReadMs: 0,
                        coverReadMs: 0,
                        parseMetadataMs: 0,
                        durationFallbackMs: 0,
                        usedDurationFallback: false,
                    },
                };
            }
        });

        const songsToPersist = processedSongs
            .map(result => result.song)
            .filter((song): song is LocalSong => song !== null);
        const aggregateMetrics = processedSongs.reduce((acc, result) => {
            acc.getFileMs += result.metrics.getFileMs;
            acc.lyricReadMs += result.metrics.lyricReadMs;
            acc.coverReadMs += result.metrics.coverReadMs;
            acc.parseMetadataMs += result.metrics.parseMetadataMs;
            acc.durationFallbackMs += result.metrics.durationFallbackMs;
            acc.durationFallbackCount += result.metrics.usedDurationFallback ? 1 : 0;
            return acc;
        }, {
            getFileMs: 0,
            lyricReadMs: 0,
            coverReadMs: 0,
            parseMetadataMs: 0,
            durationFallbackMs: 0,
            durationFallbackCount: 0,
        });
        console.log(`[LocalMusic][Import] Prepared ${songsToPersist.length} changed audio files with concurrency=${IMPORT_CONCURRENCY} in ${formatImportDuration(performance.now() - metadataStartedAt)}.`);
        console.log(
            `[LocalMusic][Import] Preparation breakdown: getFile=${formatImportDuration(aggregateMetrics.getFileMs)}, ` +
            `lyrics=${formatImportDuration(aggregateMetrics.lyricReadMs)}, ` +
            `folderCover=${formatImportDuration(aggregateMetrics.coverReadMs)}, ` +
            `parseBlob=${formatImportDuration(aggregateMetrics.parseMetadataMs)}, ` +
            `durationFallback=${formatImportDuration(aggregateMetrics.durationFallbackMs)} ` +
            `(${aggregateMetrics.durationFallbackCount} files).`,
        );

        if (diffPlan.removedSongs.length > 0) {
            const removedIds = diffPlan.removedSongs.map(song => song.id);
            removedIds.forEach(id => deleteSongFileHandle(id));
            await dbDeleteLocalSongs(removedIds);
            // 文件确实不在了：歌单里那一行跟着删（读歌单时的修补也会删，这里不等到那时候）。
            await dropDeletedSongsFromPlaylists(removedIds);
        }

        const importedSongs = [...diffPlan.reusedSongs];
        try {
            const persistStartedAt = performance.now();
            await saveLocalSongs(songsToPersist);
            await saveLocalLibrarySnapshot(diffPlan.snapshot);
            console.log(`[LocalMusic][Import] Persisted ${songsToPersist.length} changed songs in ${formatImportDuration(performance.now() - persistStartedAt)}.`);
            importedSongs.push(...songsToPersist);
        } catch (saveError) {
            console.error('[LocalMusic][Import] Failed to save imported songs:', saveError);
            songsToPersist.forEach(song => deleteSongFileHandle(song.id));
            throw saveError;
        }

        console.log(`[LocalMusic][Import] Finished importing "${rootFolderName}" with ${importedSongs.length}/${diffPlan.totalAudioFiles} available songs in ${formatImportDuration(performance.now() - importStartedAt)}.`);
        notifyLocalMusicUpdated();
        void hydrateImportedSongsInBackground(rootFolderName, songsToPersist).catch((error: unknown) => {
            console.error(`[LocalMusic][Import] Background metadata hydration failed for "${rootFolderName}":`, error);
        });

        return importedSongs;
    } catch (error) {
        if ((error as Error).name === 'AbortError') {
            // User cancelled the picker
            return [];
        }
        throw error;
    }
}
