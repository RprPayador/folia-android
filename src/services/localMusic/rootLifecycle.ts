import type { LocalSong } from '../../types';
import {
    deleteDirHandle,
    deleteLocalLibrarySnapshot,
    deleteLocalSong as dbDeleteLocalSong,
    deleteLocalSongs as dbDeleteLocalSongs,
    getDirHandles,
    getLocalSongs,
} from '../db';
import i18n from '../../i18n/config';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import { removeCachedCover } from '../coverCache';
import { getLocalLibraryAvailability } from '../localLibraryAvailability';
import { normalizeLocalFolderPath, runLocalFolderMutation, setLocalFolderIgnored } from '../localLibraryFolderIgnore';
import { hasAndroidLocalLibraryBridge } from '../../utils/androidRuntime';
import {
    getAndroidLocalRoots,
    importAndroidLocalFolder,
    probeAndroidLocalRootAccess,
    reauthorizeAndroidLocalRoot,
    releaseAndroidLocalRoot,
} from '../androidLocalMusicBridge';
import {
    LocalFolderAccessLostError,
    LocalFolderUnavailableError,
    notifyLocalMusicUpdated,
    PickedFolderMismatchError,
    relativePathInRoot,
    resolveLocalSongRootFolderName,
} from './pathAndSnapshot';
import {
    bumpRemovedRootGeneration,
    cleanupDirHandleIfUnused,
    clearSongRuntimeCaches,
    deleteSongFileHandle,
    getImportDirectoryHandle,
    isLostRoot,
    markRootLost,
    querySavedHandlePermission,
    resolveFileHandleFromDirHandle,
} from './handleAndCover';
import {
    createAndroidImportHooks,
    dropDeletedSongsFromPlaylists,
    importFolder,
    importFolderContents,
} from './importAndHydration';

// Local root lifecycle: song/folder deletion, root removal, access probing, reauthorization, rescanning, and ignore cleanup.

export interface LocalFolderRescanOptions {
    /**
     * 文件夹这次读不到（LocalFolderUnavailableError）时要不要在界面上说一声。默认说：手动重扫的人得知道为什么没反应。
     * 自动扫描传 false，它只把原因记在自己的状态里。不管说不说，错都照样抛给调用方。
     */
    announceUnavailable?: boolean;
    /**
     * Whether a root whose saved handle is lost opens the folder picker to be put back in place. Default yes: a
     * manual rescan is the listener's click. The automatic scan passes false - nothing unattended opens a picker.
     */
    reauthorizeIfLost?: boolean;
}

/** Whether an imported root can still be reached through its saved handle. */
export type LocalRootAccess = 'ok' | 'dead' | 'missing';

export type LocalRootReauthorizeResult = 'restored' | 'cancelled' | 'mismatch' | 'retry' | 'failed';

// How many of a root's songs are looked up in the picked folder to tell it is the same folder.
const REAUTHORIZE_SAMPLE_SIZE = 24;

// Delete local song
export async function deleteLocalSong(id: string): Promise<void> {
    // Remove fileHandle from memory
    deleteSongFileHandle(id);
    await Promise.all([
        dbDeleteLocalSong(id),
        removeCachedCover(`cover_local_${id}`),
    ]);
}

// Delete songs by their specific IDs
export function deleteSongsByIds(songIds: string[]): Promise<void> {
    const uniqueSongIds = Array.from(new Set(songIds));
    if (uniqueSongIds.length === 0) return Promise.resolve();
    return runLocalFolderMutation(() => deleteSongsByIdsContents(uniqueSongIds));
}

async function deleteSongsByIdsContents(songIds: string[]): Promise<void> {
    const uniqueSongIds = Array.from(new Set(songIds));
    if (uniqueSongIds.length === 0) return;
    const allSongs = await getLocalSongs();
    const deletedIdSet = new Set(uniqueSongIds);
    const affectedRoots = new Set(
        allSongs
            .filter(song => deletedIdSet.has(song.id))
            .map(song => resolveLocalSongRootFolderName(song))
            .filter((root): root is string => Boolean(root)),
    );
    uniqueSongIds.forEach(id => {
        clearSongRuntimeCaches(id);
    });
    await Promise.all([
        dbDeleteLocalSongs(uniqueSongIds),
        ...uniqueSongIds.map(id => removeCachedCover(`cover_local_${id}`)),
    ]);
    await dropDeletedSongsFromPlaylists(uniqueSongIds);
    // One root at a time: each cleanup reads and rewrites the same handle row, and side by side
    // the last write would put back the roots the others had just removed.
    for (const root of affectedRoots) await cleanupDirHandleIfUnused(root);
    notifyLocalMusicUpdated();
    console.log(`[LocalMusic] Deleted ${uniqueSongIds.length} songs by ID`);
}

// Removes an imported root from the app, including empty roots, without deleting disk files.
export function removeImportedRoot(rootFolderName: string): Promise<void> {
    return runLocalFolderMutation(() => removeImportedRootContents(rootFolderName));
}

async function removeImportedRootContents(rootFolderName: string): Promise<void> {
    const normalizedRoot = normalizeLocalFolderPath(rootFolderName).split('/')[0];
    if (!normalizedRoot) return;
    bumpRemovedRootGeneration(normalizedRoot);

    const allSongs = await getLocalSongs();
    const songIds = allSongs
        .filter(song => resolveLocalSongRootFolderName(song) === normalizedRoot)
        .map(song => song.id);

    if (songIds.length > 0) {
        await deleteSongsByIdsContents(songIds);
    }
    await Promise.all([
        deleteDirHandle(normalizedRoot),
        deleteLocalLibrarySnapshot(normalizedRoot),
        ...(hasAndroidLocalLibraryBridge() ? [releaseAndroidLocalRoot(normalizedRoot)] : []),
    ]);
    notifyLocalMusicUpdated();
}

// 手动重扫的入口有好几个（歌单页、目录树、首页、歌词设置），各自对失败的处理不一样，有的只记日志。
// 「文件夹现在读不到」在这里统一说，免得每个入口各写一遍。
const announceUnavailableFolders = (errors: readonly LocalFolderUnavailableError[]): void => {
    if (errors.length === 0) return;
    const folder = errors.map(error => error.rootFolderName).join(', ');
    const key = errors.some(error => error.reason === 'unreadable') ? 'localMusic.folderUnreadable' : 'localMusic.folderScanEmpty';
    setStatusMessage({ type: 'error', text: i18n.t(key, { folder }), note: i18n.t('localMusic.folderUnavailableNote') });
};

/**
 * Each imported root that holds songs, with whether its saved handle still reaches the folder: 'dead' when
 * the handle no longer answers (see DEAD_HANDLE_TIMEOUT_MS) or refuses, 'missing' when there is no saved
 * handle at all (a save that failed, as it did in 0.8.1 beside a dead handle). Such a root's songs cannot be
 * found again after a restart until the folder is picked again (reauthorizeLocalRoot).
 */
export async function probeLocalRootAccess(): Promise<Array<{ rootFolderName: string; songCount: number; access: LocalRootAccess }>> {
    if (hasAndroidLocalLibraryBridge()) {
        return await probeAndroidLocalRootAccess(await getLocalSongs());
    }
    const [songs, handles] = await Promise.all([getLocalSongs(), getDirHandles()]);
    const songCounts = new Map<string, number>();
    songs.forEach(song => {
        const root = resolveLocalSongRootFolderName(song);
        if (root) songCounts.set(root, (songCounts.get(root) ?? 0) + 1);
    });
    return await Promise.all(Array.from(songCounts, async ([rootFolderName, songCount]) => {
        const handle = handles[rootFolderName] as FileSystemDirectoryHandle | undefined;
        if (!handle) return { rootFolderName, songCount, access: 'missing' as const };
        // Only a handle that does not answer is lost. 'prompt' is the browser build after a restart: a rescan
        // asks for the permission again, no folder needs picking.
        const permission = await querySavedHandlePermission(handle, rootFolderName);
        return { rootFolderName, songCount, access: permission === 'dead' ? 'dead' as const : 'ok' as const };
    }));
}

/**
 * Whether a picked folder holds a root's songs: up to REAUTHORIZE_SAMPLE_SIZE of them, spread evenly over the
 * root (not its first ones, which are one album), are looked up at their paths, and at least half must be there.
 * A root without songs matches any folder.
 */
async function pickedFolderHoldsRoot(dirHandle: FileSystemDirectoryHandle, rootFolderName: string, rootSongs: readonly LocalSong[]) {
    const withPaths = rootSongs.filter(song => song.filePath);
    const step = Math.max(1, withPaths.length / REAUTHORIZE_SAMPLE_SIZE);
    const sample: LocalSong[] = [];
    for (let index = 0; index < withPaths.length && sample.length < REAUTHORIZE_SAMPLE_SIZE; index += step) {
        sample.push(withPaths[Math.floor(index)]);
    }
    let found = 0;
    for (const song of sample) {
        try {
            await resolveFileHandleFromDirHandle(dirHandle, relativePathInRoot(song, rootFolderName));
            found += 1;
        } catch {
            // Not at that path in the picked folder.
        }
    }
    const holds = sample.length === 0 || found * 2 >= sample.length;
    console.log(`[LocalMusic] Picked folder "${dirHandle.name}" holds ${found}/${sample.length} sampled songs of "${rootFolderName}": ${holds ? 'same folder' : 'not it'}`);
    return holds;
}

/**
 * Lets the listener pick an imported root's folder again and puts it back in place: the new handle is saved
 * under the root's old name and the root is rescanned as itself, so every song keeps its id - and with it its
 * playlists, matched lyrics, notes and the rest. A folder that does not hold the root's songs is refused
 * ('mismatch') before anything is written (pickedFolderHoldsRoot), and so is one whose rescan would remove
 * most of them, since that would take them for deleted. 'retry' when the picker refused to open because the
 * click's user activation ran out.
 *
 * Call it straight from a click: the picker needs the click's user activation.
 */
export async function reauthorizeLocalRoot(rootFolderName: string): Promise<LocalRootReauthorizeResult> {
    if (hasAndroidLocalLibraryBridge()) {
        return await runLocalFolderMutation(() => reauthorizeAndroidLocalRoot(rootFolderName, createAndroidImportHooks()));
    }
    const availability = getLocalLibraryAvailability();
    if (!availability.supported) throw new Error(`Local library unavailable: ${availability.reason}`);
    let dirHandle: FileSystemDirectoryHandle;
    try {
        const picker = window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> };
        dirHandle = await picker.showDirectoryPicker();
    } catch (error) {
        if ((error as Error).name === 'AbortError') return 'cancelled';
        if ((error as Error).name === 'SecurityError') {
            console.warn(`[LocalMusic] The folder picker for "${rootFolderName}" needs a fresh click`, error);
            return 'retry';
        }
        throw error;
    }

    const rootSongs = (await getLocalSongs()).filter(song => resolveLocalSongRootFolderName(song) === rootFolderName);
    if (!await pickedFolderHoldsRoot(dirHandle, rootFolderName, rootSongs)) return 'mismatch';

    // Saving the new handle takes the root off the lost list; still on it afterwards, the handle did not store
    // and the root would be lost again at the next start.
    markRootLost(rootFolderName);
    try {
        await runLocalFolderMutation(() => importFolderContents(dirHandle, rootFolderName, { reauthorizing: true }));
    } catch (error) {
        if (error instanceof PickedFolderMismatchError) {
            console.warn('[LocalMusic] Not rescanning the picked folder', error);
            return 'mismatch';
        }
        throw error;
    }
    if (isLostRoot(rootFolderName)) {
        console.error(`[LocalMusic] Rescanned "${rootFolderName}" but its new folder handle was not saved`);
        return 'failed';
    }
    console.log(`[LocalMusic] Folder access to "${rootFolderName}" restored from "${dirHandle.name}"`);
    return 'restored';
}

// Resync folder: refresh an imported folder in place using the persisted root handle
export async function resyncFolder(folderName: string, options: LocalFolderRescanOptions = {}): Promise<LocalSong[] | null> {
    // Only root imports have persisted directory handles. Derived child folders
    // should resync through their imported root folder handle.
    const rootFolderName = folderName.split('/')[0] || folderName;
    let importedSongs: LocalSong[];
    try {
        importedSongs = await importFolder(rootFolderName);
    } catch (error) {
        // The saved handle is lost (Electron 43.8.12 dropped the ones older versions saved): asking for the
        // folder again is the only way back, and this is the listener's own click asking to rescan it.
        if (error instanceof LocalFolderAccessLostError && options.reauthorizeIfLost !== false) {
            const result = await reauthorizeLocalRoot(rootFolderName);
            if (result === 'restored') return (await getLocalSongs()).filter(song => resolveLocalSongRootFolderName(song) === rootFolderName);
            if (result === 'mismatch') setStatusMessage({ type: 'error', text: i18n.t('localFolderAccess.mismatch', { folder: rootFolderName }) });
            if (result === 'retry') setStatusMessage({ type: 'info', text: i18n.t('localFolderAccess.clickAgain', { folder: rootFolderName }) });
            if (result === 'failed') setStatusMessage({ type: 'error', text: i18n.t('localFolderAccess.result.failed') });
            return null;
        }
        if (error instanceof LocalFolderUnavailableError && options.announceUnavailable !== false) announceUnavailableFolders([error]);
        throw error;
    }

    // If user cancelled (empty array), return null to indicate cancellation
    if (importedSongs.length === 0) {
        return null;
    }

    return importedSongs;
}

// Resyncs all imported local roots once, even when the song list contains nested folders.
export async function resyncAllFolders(): Promise<LocalSong[] | null> {
    const allSongs = await getLocalSongs();
    const handles = await getDirHandles();
    const androidRoots = hasAndroidLocalLibraryBridge() ? await getAndroidLocalRoots() : {};
    const rootFolderNames = Array.from(new Set(
        [...Object.keys(handles), ...Object.keys(androidRoots), ...allSongs
            .map(song => resolveLocalSongRootFolderName(song, { preferFolderName: true, trim: true }))
            .filter((rootFolderName): rootFolderName is string => Boolean(rootFolderName))],
    ));

    if (rootFolderNames.length === 0) {
        return null;
    }

    // 一个文件夹扫不了不耽误别的：其余的照常扫完，最后再把读不到的那几个报出来，并把第一个错抛给调用方。
    const importedSongs: LocalSong[] = [];
    const unavailable: LocalFolderUnavailableError[] = [];
    const otherErrors: unknown[] = [];
    for (const rootFolderName of rootFolderNames) {
        try {
            const rootSongs = await importFolder(rootFolderName);
            importedSongs.push(...rootSongs);
        } catch (error) {
            if (error instanceof LocalFolderUnavailableError) {
                unavailable.push(error);
            } else {
                otherErrors.push(error);
            }
        }
    }
    announceUnavailableFolders(unavailable);
    if (otherErrors.length > 0) throw otherErrors[0];
    if (unavailable.length > 0) throw unavailable[0];

    return importedSongs;
}

// Clear the app's ignore flag and rescan immediately; disk ignore rules still apply.
export async function clearFolderIgnore(folderName: string): Promise<void> {
    const rootFolderName = normalizeLocalFolderPath(folderName).split('/')[0];
    if (hasAndroidLocalLibraryBridge()) {
        return runLocalFolderMutation(async () => {
            await setLocalFolderIgnored(folderName, false);
            try {
                await importAndroidLocalFolder(rootFolderName, createAndroidImportHooks());
            } catch (error) {
                if (error instanceof LocalFolderUnavailableError) announceUnavailableFolders([error]);
                throw error;
            }
        });
    }
    const dirHandle = await getImportDirectoryHandle(rootFolderName);
    if (!dirHandle) return;
    return runLocalFolderMutation(async () => {
        await setLocalFolderIgnored(folderName, false);
        try {
            await importFolderContents(dirHandle, rootFolderName);
        } catch (error) {
            // 忽略标记已经取消；文件夹现在读不到，里面的歌等下一次扫得到的时候再进来。
            if (error instanceof LocalFolderUnavailableError) announceUnavailableFolders([error]);
            throw error;
        }
    });
}

// Delete all songs from a specific folder (and its nested children)
export function deleteFolderSongs(folderName: string): Promise<void> {
    return runLocalFolderMutation(() => deleteFolderContents(folderName));
}

async function deleteFolderContents(folderName: string): Promise<void> {
    folderName = normalizeLocalFolderPath(folderName);
    if (!folderName.includes('/')) return removeImportedRootContents(folderName);
    await setLocalFolderIgnored(folderName, true);
    // Get all local songs
    const allSongs = await getLocalSongs();

    // Filter songs that belong to this folder OR are nested under it
    const songsToDelete = allSongs.filter(song =>
        song.folderName === folderName || (song.folderName && song.folderName.startsWith(`${folderName}/`)),
    );

    const songIdsToDelete = songsToDelete.map(song => song.id);
    songIdsToDelete.forEach(id => {
        clearSongRuntimeCaches(id);
    });
    await Promise.all([
        dbDeleteLocalSongs(songIdsToDelete),
        ...songIdsToDelete.map(id => removeCachedCover(`cover_local_${id}`)),
    ]);
    await dropDeletedSongsFromPlaylists(songIdsToDelete);

    notifyLocalMusicUpdated();
    console.log(`[LocalMusic] Deleted ${songsToDelete.length} songs from folder tree: ${folderName}`);
}
