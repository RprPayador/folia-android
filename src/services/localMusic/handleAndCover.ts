import type { LocalSong } from '../../types';
import {
    deleteDirHandle,
    deleteDirHandles,
    deleteLocalLibrarySnapshot,
    deleteLocalLibrarySnapshots,
    getDirHandles,
    getLocalLibrarySnapshot,
    getLocalSongs,
    saveLocalSong,
} from '../db';
import { parseEmbeddedMetadataAsync, type EmbeddedMetadataResult } from '../../utils/localMetadataWorkerClient';
import { createSafeObjectUrl } from '../../utils/blobGuards';
import { repairFlacMetadata } from '../../utils/flacMetadataRepair';
import { stageLocalCoverAsset } from '../localCoverAssetService';
import { hasLocalCoverBinary } from '../localCoverBinaryStore';
import { getLocalLibraryAvailability } from '../localLibraryAvailability';
import { hasAndroidLocalLibraryBridge } from '../../platform/runtime';
import {
    cleanupAndroidLocalRootsIfUnused,
    ensureAndroidLocalSongCoverAsset,
    fetchAndroidLocalSongBlob,
    resolveAndroidLocalAudioUrl,
} from '../androidLocalMusicBridge';
import {
    LocalFolderAccessLostError,
    relativePathInRoot,
    resolveLocalSongRootFolderName,
} from './pathAndSnapshot';

// Singleton runtime state for local file handles and covers, plus handle permission checks, recovery, audio loading, and embedded cover extraction.

export type EmbeddedMetadata = EmbeddedMetadataResult;

// In-memory storage for hot-path access. Persistent recovery uses directory handles from IndexedDB.
const fileHandleMap = new Map<string, FileSystemFileHandle>();
const localCoverAssetRequestMap = new Map<string, Promise<LocalSong>>();
// 解析过、确认没有内嵌封面的文件：歌曲 id → 当时文件的「大小:修改时间」。没封面时没有可落库的东西，
// 不记下来的话每次播放都要在出声前把文件重新解析一遍。文件被替换后大小或修改时间变了，就会重新解析。
const songsWithoutEmbeddedCover = new Map<string, string>();
/**
 * Roots whose saved handle was found dead in this run. Asked again, they fail at once instead of waiting
 * DEAD_HANDLE_TIMEOUT_MS each time: playback would otherwise stall on every song of the root, and a click that
 * leads to the folder picker would spend most of its user activation waiting. Saving a new handle for the
 * root takes it off the list.
 */
const lostRootNames = new Set<string>();
const removedRootGenerations = new Map<string, number>();

export function setSongFileHandle(songId: string, handle: FileSystemFileHandle): void {
    fileHandleMap.set(songId, handle);
}

export function getSongFileHandle(songId: string): FileSystemFileHandle | undefined {
    return fileHandleMap.get(songId);
}

export function deleteSongFileHandle(songId: string): void {
    fileHandleMap.delete(songId);
}

export function clearSongRuntimeCaches(songId: string): void {
    fileHandleMap.delete(songId);
    localCoverAssetRequestMap.delete(songId);
    songsWithoutEmbeddedCover.delete(songId);
}

export function isLostRoot(rootFolderName: string): boolean {
    return lostRootNames.has(rootFolderName);
}

export function markRootLost(rootFolderName: string): void {
    lostRootNames.add(rootFolderName);
}

export function clearLostRoot(rootFolderName: string): void {
    lostRootNames.delete(rootFolderName);
}

export function getRemovedRootGeneration(rootFolderName: string): number | undefined {
    return removedRootGenerations.get(rootFolderName);
}

export function bumpRemovedRootGeneration(rootFolderName: string): number {
    const nextGeneration = (removedRootGenerations.get(rootFolderName) || 0) + 1;
    removedRootGenerations.set(rootFolderName, nextGeneration);
    return nextGeneration;
}

// How long a saved handle may take to answer before it counts as dead. Electron 43.8.12 took in Chromium's
// "[FSA] Validate StorageKey and origin when serializing handles" (71ea1e9367a7): a directory handle an earlier
// version saved in IndexedDB carries no origin, is dropped when it is read back, and every call on it -
// queryPermission, isSameEntry, values() - then never settles. A live handle answers in milliseconds.
const DEAD_HANDLE_TIMEOUT_MS = 3000;
const DEAD_HANDLE = Symbol('dead-handle');

/** Settles with the call's result, or with DEAD_HANDLE when a saved handle does not answer in time. */
function answerOrDead<T>(call: Promise<T>): Promise<T | typeof DEAD_HANDLE> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<typeof DEAD_HANDLE>(resolve => { timer = setTimeout(() => resolve(DEAD_HANDLE), DEAD_HANDLE_TIMEOUT_MS); });
    return Promise.race([call, timeout]).finally(() => clearTimeout(timer));
}

type PermissionAwareDirectoryHandle = FileSystemDirectoryHandle & {
    queryPermission: (descriptor: { mode: 'read' | 'readwrite'; }) => Promise<PermissionState>;
    requestPermission: (descriptor: { mode: 'read' | 'readwrite'; }) => Promise<PermissionState>;
};

/** A saved root handle's read permission, or 'dead' when the handle no longer answers or throws. */
export async function querySavedHandlePermission(handle: FileSystemDirectoryHandle, rootFolderName?: string): Promise<PermissionState | 'dead'> {
    if (rootFolderName && lostRootNames.has(rootFolderName)) return 'dead';
    let permission: PermissionState | 'dead';
    try {
        const call = (handle as PermissionAwareDirectoryHandle).queryPermission({ mode: 'read' });
        const answer = await answerOrDead(call);
        permission = answer === DEAD_HANDLE ? 'dead' : answer;
        // A dropped handle never answers; one that was only slow (a busy start) answers late and is let back.
        if (answer === DEAD_HANDLE && rootFolderName) {
            call.then(() => { lostRootNames.delete(rootFolderName); }, () => undefined);
        }
    } catch (error) {
        console.warn(`[LocalMusic] Saved directory handle "${handle.name}" failed its permission check`, error);
        permission = 'dead';
    }
    if (permission === 'dead' && rootFolderName) lostRootNames.add(rootFolderName);
    return permission;
}

export async function getImportDirectoryHandle(expectedRootName?: string): Promise<FileSystemDirectoryHandle | null> {
    if (expectedRootName) {
        const dirHandles = await getDirHandles();
        const persistedHandle = dirHandles[expectedRootName] as FileSystemDirectoryHandle | undefined;

        if (!persistedHandle) {
            throw new LocalFolderAccessLostError(expectedRootName);
        }

        const permissionAwareHandle = persistedHandle as PermissionAwareDirectoryHandle;

        let permission = await querySavedHandlePermission(persistedHandle, expectedRootName);
        if (permission === 'dead') {
            throw new LocalFolderAccessLostError(expectedRootName);
        }
        if (permission !== 'granted') {
            permission = await permissionAwareHandle.requestPermission({ mode: 'read' });
        }

        if (permission !== 'granted') {
            return null;
        }

        return persistedHandle;
    }

    const availability = getLocalLibraryAvailability();
    if (!availability.supported) throw new Error(`Local library unavailable: ${availability.reason}`);

    const picker = (window as Window & {
        showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>;
    }).showDirectoryPicker;
    if (typeof picker !== 'function') {
        throw new Error('Local library unavailable: showDirectoryPicker is not supported');
    }
    return await picker.call(window);
}

export async function findImportedRootForHandle(dirHandle: FileSystemDirectoryHandle): Promise<string | null> {
    const dirHandles = await getDirHandles();
    const isSameEntry = (dirHandle as {
        isSameEntry?: (other: FileSystemHandle) => Promise<boolean>;
    }).isSameEntry;

    if (typeof isSameEntry !== 'function') {
        return null;
    }

    const compareEntry = isSameEntry.bind(dirHandle);
    // Side by side: a dropped handle answers only by timing out, and one after another they would add up.
    const matches = await Promise.all(Object.entries(dirHandles).map(async ([rootFolderName, persistedHandle]) => {
        if (lostRootNames.has(rootFolderName)) return null;
        try {
            const same = await answerOrDead(compareEntry(persistedHandle));
            if (same === DEAD_HANDLE) {
                lostRootNames.add(rootFolderName);
                console.warn(`[LocalMusic][Import] Saved handle of "${rootFolderName}" did not answer; not comparing with it`);
                return null;
            }
            return same ? rootFolderName : null;
        } catch (error) {
            console.warn(`[LocalMusic][Import] Failed to compare imported directory with "${rootFolderName}":`, error);
            return null;
        }
    }));
    const matched = matches.find((rootFolderName): rootFolderName is string => rootFolderName !== null);
    if (matched) return matched;

    return null;
}

export async function extractEmbeddedMetadata(file: File, includeCover = false): Promise<EmbeddedMetadata> {
    const parsed = await parseEmbeddedMetadataAsync(file, includeCover);
    if (!parsed) {
        throw new Error('Metadata worker returned null');
    }
    return parsed;
}

export async function resolveFileHandleFromDirHandle(
    dirHandle: FileSystemDirectoryHandle,
    relativePathFromRoot: string,
): Promise<FileSystemFileHandle> {
    const pathSegments = relativePathFromRoot.split('/').filter(Boolean);
    if (pathSegments.length === 0) {
        throw new Error('Cannot resolve a file handle from an empty path.');
    }

    const fileName = pathSegments[pathSegments.length - 1];
    const directorySegments = pathSegments.slice(0, -1);

    let currentDir = dirHandle;
    for (const segment of directorySegments) {
        currentDir = await currentDir.getDirectoryHandle(segment);
    }

    return await currentDir.getFileHandle(fileName);
}

async function recoverFileHandleFromPersistedDirectory(song: LocalSong): Promise<FileSystemFileHandle | null> {
    const rootFolderName = resolveLocalSongRootFolderName(song);
    if (!rootFolderName || !song.filePath) {
        return null;
    }

    const dirHandles = await getDirHandles();
    const rootDirHandle = dirHandles[rootFolderName] as FileSystemDirectoryHandle | undefined;
    if (!rootDirHandle) {
        return null;
    }

    const permission = await querySavedHandlePermission(rootDirHandle, rootFolderName);
    if (permission !== 'granted') {
        return null;
    }

    const relativePathFromRoot = relativePathInRoot(song, rootFolderName);

    try {
        const recoveredHandle = await resolveFileHandleFromDirHandle(rootDirHandle, relativePathFromRoot);
        fileHandleMap.set(song.id, recoveredHandle);
        song.fileHandle = recoveredHandle;
        await saveLocalSong(song);
        return recoveredHandle;
    } catch (error) {
        console.warn(`[LocalMusic] Failed to recover file handle for ${song.filePath}:`, error);
        return null;
    }
}

async function getAccessibleFileHandle(song: LocalSong): Promise<FileSystemFileHandle | null> {
    let fileHandle = fileHandleMap.get(song.id);

    if (!fileHandle && song.fileHandle) {
        fileHandle = song.fileHandle;
        fileHandleMap.set(song.id, fileHandle);
    }

    if (fileHandle) {
        return fileHandle;
    }

    return await recoverFileHandleFromPersistedDirectory(song);
}

export async function cleanupDirHandlesIfUnused(rootFolderNames: Iterable<string>): Promise<void> {
    const uniqueRoots = Array.from(new Set(rootFolderNames)).filter(Boolean);
    if (uniqueRoots.length === 0) return;

    if (hasAndroidLocalLibraryBridge()) {
        await cleanupAndroidLocalRootsIfUnused(uniqueRoots);
        return;
    }

    const snapshots = await Promise.all(uniqueRoots.map(root => getLocalLibrarySnapshot(root)));
    const candidateRoots = uniqueRoots.filter((_, index) => !snapshots[index]?.ignoredFolderPaths?.length);
    if (candidateRoots.length === 0) return;

    let allSongs: LocalSong[];
    try {
        allSongs = await getLocalSongs();
    } catch (error) {
        console.warn(`[LocalMusic] Skipping directory handle cleanup for "${candidateRoots.join(', ')}" because local songs could not be read:`, error);
        return;
    }

    const usedRoots = new Set<string>();
    for (const song of allSongs) {
        const songRoot = resolveLocalSongRootFolderName(song);
        if (songRoot) usedRoots.add(songRoot);
    }

    const unusedRoots = candidateRoots.filter(root => !usedRoots.has(root));
    if (unusedRoots.length === 0) return;

    const removed = unusedRoots.length === 1
        ? await deleteDirHandle(unusedRoots[0])
        : await deleteDirHandles(unusedRoots);
    if (unusedRoots.length === 1) {
        await deleteLocalLibrarySnapshot(unusedRoots[0]);
    } else {
        await deleteLocalLibrarySnapshots(unusedRoots);
    }

    const label = unusedRoots.join(', ');
    if (removed) console.log(`[LocalMusic] Removed persisted directory handle for ${label}`);
    else console.warn(`[LocalMusic] Persisted directory handle for ${label} could not be removed`);
}

export async function cleanupDirHandleIfUnused(rootFolderName: string): Promise<void> {
    await cleanupDirHandlesIfUnused([rootFolderName]);
}

// Get audio blob from local song using fileHandle or Android SAF streaming proxy
// Returns streaming/blob URL if accessible, null otherwise
export async function getAudioFromLocalSong(song: LocalSong): Promise<string | null> {
    if (song.androidTreeUri && song.androidDocumentUri) {
        return await resolveAndroidLocalAudioUrl(song);
    }

    const fileHandle = await getAccessibleFileHandle(song);

    if (fileHandle) {
        try {
            const file = await fileHandle.getFile();
            return await getAudioFromFile(file);
        } catch (error) {
            console.error('[LocalMusic] Failed to get file from handle:', error);
            // File may have been moved or the stored handle may have become stale.
            fileHandleMap.delete(song.id);
        }
    }

    const recoveredHandle = await recoverFileHandleFromPersistedDirectory(song);
    if (recoveredHandle) {
        try {
            const file = await recoveredHandle.getFile();
            return await getAudioFromFile(file);
        } catch (error) {
            console.error('[LocalMusic] Failed to get file from recovered directory handle:', error);
            fileHandleMap.delete(song.id);
        }
    }

    // No accessible handle available - permission may need to be restored or the file moved.
    console.warn(`[LocalMusic] No accessible handle for song ${song.id}. Permission restore or re-import is required.`);
    return null;
}

/** Resolves the current File for playback recovery without changing the song or minting a URL. */
export async function getFileFromLocalSong(song: LocalSong): Promise<File | null> {
    if (song.androidTreeUri && song.androidDocumentUri) {
        const blob = await fetchAndroidLocalSongBlob(song);
        if (!blob) return null;
        return new File([blob], song.fileName, {
            type: song.mimeType || blob.type || 'audio/*',
            lastModified: song.fileLastModified ?? Date.now(),
        });
    }

    const fileHandle = await getAccessibleFileHandle(song);
    if (fileHandle) {
        try {
            return await fileHandle.getFile();
        } catch (error) {
            console.warn(`[LocalMusic] Failed to read local recovery input for ${song.id}:`, error);
            fileHandleMap.delete(song.id);
        }
    }

    const recoveredHandle = await recoverFileHandleFromPersistedDirectory(song);
    if (!recoveredHandle) return null;
    try {
        return await recoveredHandle.getFile();
    } catch (error) {
        console.warn(`[LocalMusic] Failed to read recovered local input for ${song.id}:`, error);
        fileHandleMap.delete(song.id);
        return null;
    }
}

/**
 * The local file's raw bytes, for callers that need the audio itself rather than a URL to it.
 *
 * Automix separation is the caller: it must not mint a blob URL only to read it once and then have to
 * revoke it, and a local file never enters the online media cache, so its bytes are reachable only
 * from its own handle. Mirrors getAudioFromLocalSong's resolution (accessible handle, else a recover)
 * but returns the ArrayBuffer. Null when no handle can be reached - permission not restored, or moved.
 */
export async function getLocalSongArrayBuffer(song: LocalSong): Promise<ArrayBuffer | null> {
    if (song.androidTreeUri && song.androidDocumentUri) {
        const blob = await fetchAndroidLocalSongBlob(song);
        return blob ? await blob.arrayBuffer() : null;
    }

    const fileHandle = await getAccessibleFileHandle(song);
    if (!fileHandle) {
        console.warn(`[LocalMusic] No accessible handle for song ${song.id} (automix bytes)`);
        return null;
    }
    try {
        return await (await fileHandle.getFile()).arrayBuffer();
    } catch (error) {
        console.error('[LocalMusic] Failed to read local bytes:', error);
        fileHandleMap.delete(song.id);
        return null;
    }
}

// Extracts and persists one song's embedded cover after an explicit playback-time request.
async function extractAndPersistSongCover(
    song: LocalSong,
    fileHandle: FileSystemFileHandle,
): Promise<LocalSong> {
    const file = await fileHandle.getFile();
    const fileRevision = `${file.size}:${file.lastModified}`;
    if (songsWithoutEmbeddedCover.get(song.id) === fileRevision) return song;
    const metadata = await extractEmbeddedMetadata(file, true);
    if (!metadata.cover || !metadata.coverAssetId) {
        songsWithoutEmbeddedCover.set(song.id, fileRevision);
        return song;
    }
    songsWithoutEmbeddedCover.delete(song.id);
    stageLocalCoverAsset(metadata.coverAssetId, metadata.cover);

    const updatedSong: LocalSong = {
        ...song,
        localCoverAssetId: metadata.coverAssetId,
        localCoverSource: 'embedded',
        fileHandle,
    };
    Object.assign(song, updatedSong);
    await saveLocalSong(updatedSong);
    return updatedSong;
}

export async function ensureLocalSongCoverAsset(song: LocalSong): Promise<LocalSong> {
    if (song.localCoverAssetId && await hasLocalCoverBinary(song.localCoverAssetId)) return song;
    if (song.localCoverSource === 'folder') return song;

    let pendingRequest = localCoverAssetRequestMap.get(song.id);
    if (!pendingRequest) {
        pendingRequest = (async () => {
            if (song.androidTreeUri && song.androidDocumentUri) {
                try {
                    return await ensureAndroidLocalSongCoverAsset(song);
                } catch (error) {
                    console.warn(`[LocalMusic] Failed to ensure Android embedded cover for ${song.fileName}:`, error);
                    return song;
                } finally {
                    localCoverAssetRequestMap.delete(song.id);
                }
            }

            const fileHandle = await getAccessibleFileHandle(song);
            if (!fileHandle) {
                return song;
            }

            try {
                return await extractAndPersistSongCover(song, fileHandle);
            } catch (error) {
                console.warn(`[LocalMusic] Failed to ensure embedded cover for ${song.fileName}:`, error);
                fileHandleMap.delete(song.id);

                try {
                    const recoveredHandle = await recoverFileHandleFromPersistedDirectory(song);
                    if (!recoveredHandle) {
                        return song;
                    }

                    return await extractAndPersistSongCover(song, recoveredHandle);
                } catch (recoveryError) {
                    console.warn(`[LocalMusic] Failed to recover embedded cover for ${song.fileName}:`, recoveryError);
                    return song;
                }
            } finally {
                localCoverAssetRequestMap.delete(song.id);
            }
        })();
        localCoverAssetRequestMap.set(song.id, pendingRequest);
    }

    return await pendingRequest;
}

// Get audio blob from File object (for file input imports)
export async function getAudioFromFile(file: File): Promise<string> {
    const url = createSafeObjectUrl(await repairFlacMetadata(file, true));
    if (!url) throw new TypeError('Local audio source must be a File or Blob');
    return url;
}
