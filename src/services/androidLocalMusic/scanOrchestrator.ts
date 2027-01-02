import i18n from '../../i18n/config';
import type { LocalLibrarySnapshot, LocalSong } from '../../types';
import {
    ANDROID_LOCAL_SCAN_PROGRESS_EVENT,
    getAndroidNativePlugin,
    hasAndroidLocalLibraryBridge,
    type AndroidLocalScanProgressEvent,
    type AndroidLocalScanResult,
} from '../../platform/runtime';
import { useLyricSettingsStore } from '../../stores/useLyricSettingsStore';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import {
    deleteLocalSongs as dbDeleteLocalSongs,
    getLocalLibrarySnapshot,
    getLocalSongs,
    saveLocalLibrarySnapshot,
} from '../db';
import {
    graftUnreadableSnapshotBranches,
    isUnderAnyPath,
    resolveLocalSongRootFolderName,
} from '../localMusic/pathAndSnapshot';
import { clearEmbeddedCoverMissingCache } from './mediaAndCover';
import {
    getAndroidLocalRoots,
    resolveAndroidRootTreeUri,
    updateAndroidLocalRoots,
} from './rootRegistry';
import { buildSnapshotTreeFromScanResult } from './snapshotAndAssets';
import { prepareScannedTracks } from './trackPreparation';
import {
    dropDeletedSongsFromPlaylists,
    reconcileAndPersistPreparedTracks,
} from './trackReconciliation';
import type {
    AndroidLocalImportHooks,
    AndroidLocalRootRecord,
    AndroidLocalRootsMap,
    PersistScanOutcomeInput,
    ScanAndPersistResult,
} from './types';

// Native Android SAF directory scan orchestration, progress bridging, in-flight deduplication, and import flow.

interface InFlightRootScan {
    treeUri: string;
    reauthorizing: boolean;
    promise: Promise<ScanAndPersistResult>;
}

const inFlightRootScans = new Map<string, InFlightRootScan>();
const pendingRootScans = new Map<string, Promise<unknown>>();
let activeAndroidScanCount = 0;

/** Runs the native SAF scan while forwarding progress events and tracking active scan refcount. */
const runNativeDirectoryScanWithProgress = async (
    treeUri: string,
    rootFolderName: string,
    ignoredFolderPaths: string[],
    existingRootSongs: readonly LocalSong[],
    hooks: AndroidLocalImportHooks,
): Promise<AndroidLocalScanResult> => {
    const plugin = getAndroidNativePlugin();
    if (!plugin?.scanLocalDirectory) {
        throw new Error('Android SAF scanLocalDirectory bridge is unavailable');
    }

    const knownSignatures: Record<string, string> = {};
    for (const song of existingRootSongs) {
        if (song.filePath && song.fileSignature && song.embeddedMetadataVersion === hooks.embeddedMetadataVersion) {
            knownSignatures[song.filePath] = song.fileSignature;
        }
    }

    const forwardScanProgress = (event: Event) => {
        const detail = (event as CustomEvent<AndroidLocalScanProgressEvent | undefined>).detail;
        if (!detail || detail.folderName !== rootFolderName) return;
        if (!detail.active && activeAndroidScanCount > 1) return;
        hooks.notifyScanProgress(detail);
    };

    activeAndroidScanCount += 1;
    window.addEventListener(ANDROID_LOCAL_SCAN_PROGRESS_EVENT, forwardScanProgress);
    hooks.notifyScanProgress({ active: true, folderName: rootFolderName, totalSongs: 0, completedSongs: 0 });

    try {
        return await plugin.scanLocalDirectory({ treeUri, rootFolderName, ignoredFolderPaths, knownSignatures });
    } finally {
        window.removeEventListener(ANDROID_LOCAL_SCAN_PROGRESS_EVENT, forwardScanProgress);
        activeAndroidScanCount = Math.max(0, activeAndroidScanCount - 1);
        if (activeAndroidScanCount === 0) {
            hooks.notifyScanProgress({ active: false, folderName: rootFolderName, totalSongs: 0, completedSongs: 0 });
        }
    }
};

type ScanGuardOutcome =
    | { status: 'early-return'; result: ScanAndPersistResult }
    | {
        status: 'proceed';
        unreadablePaths: Set<string>;
        keptUnreadableSongs: LocalSong[];
        keptUnreadableSongIds: Set<string>;
        removedSongs: LocalSong[];
    };

/** Guards against empty-mount wipes and reauthorization mismatches while classifying unreadable and removed tracks. */
const evaluateScanProtectionAndRemovals = (
    rootFolderName: string,
    existingRootSongs: readonly LocalSong[],
    scanResult: AndroidLocalScanResult,
    hooks: AndroidLocalImportHooks,
    reauthorizing: boolean,
): ScanGuardOutcome => {
    if (existingRootSongs.length > 0 && scanResult.relevantFileCount === 0 && scanResult.ignoreRuleCount === 0) {
        throw hooks.createUnavailableError(rootFolderName, 'empty');
    }

    if (existingRootSongs.length === 0 && scanResult.audioTracks.length === 0) {
        setStatusMessage({
            type: 'info',
            text: i18n.t('localMusic.androidEmptyFolder', { folder: rootFolderName }),
        });
        return { status: 'early-return', result: { songs: [] } };
    }

    const unreadablePaths = new Set(scanResult.unreadablePaths);
    const currentAudioPaths = new Set(scanResult.audioTracks.map(track => track.relativePath));
    const keptUnreadableSongs = unreadablePaths.size > 0
        ? existingRootSongs.filter(song => isUnderAnyPath(song.filePath, unreadablePaths))
        : [];
    const keptUnreadableSongIds = new Set(keptUnreadableSongs.map(song => song.id));
    const removedSongs = existingRootSongs.filter(song => (
        !currentAudioPaths.has(song.filePath) && !keptUnreadableSongIds.has(song.id)
    ));

    if (reauthorizing && existingRootSongs.length > 0 && removedSongs.length * 2 > existingRootSongs.length) {
        return { status: 'early-return', result: { songs: [], mismatch: true } };
    }

    return { status: 'proceed', unreadablePaths, keptUnreadableSongs, keptUnreadableSongIds, removedSongs };
};

/** Removes deleted songs, updates root registry and snapshot, reconciles tracks in DB, and notifies listeners. */
const persistScanOutcome = async (input: PersistScanOutcomeInput): Promise<LocalSong[]> => {
    const {
        treeUri, rootFolderName, displayName, ignoredFolderPaths, lyricFormatOrder,
        scanResult, previousSnapshot, unreadablePaths, keptUnreadableSongs, removedSongs, preparedTracks, hooks,
    } = input;

    if (removedSongs.length > 0) {
        const removedIds = removedSongs.map(song => song.id);
        await dbDeleteLocalSongs(removedIds);
        await dropDeletedSongsFromPlaylists(removedIds);
    }

    const rawTree = buildSnapshotTreeFromScanResult(rootFolderName, scanResult, ignoredFolderPaths);
    const snapshot: LocalLibrarySnapshot = {
        rootFolderName,
        androidTreeUri: treeUri,
        scannedAt: Date.now(),
        ignoredFolderPaths,
        lyricFormatOrder,
        tree: graftUnreadableSnapshotBranches(rawTree, previousSnapshot?.tree, unreadablePaths),
    };

    await updateAndroidLocalRoots((roots) => {
        const existingRoot: AndroidLocalRootRecord | undefined = roots[rootFolderName];
        const nextRoots: AndroidLocalRootsMap = {
            ...roots,
            [rootFolderName]: {
                treeUri,
                displayName: displayName || rootFolderName,
                addedAt: existingRoot?.addedAt || Date.now(),
            },
        };
        return { roots: nextRoots, changed: true, result: undefined };
    });

    const finalSongs = await reconcileAndPersistPreparedTracks(
        keptUnreadableSongs,
        preparedTracks,
        clearEmbeddedCoverMissingCache,
    );
    await saveLocalLibrarySnapshot(snapshot);
    hooks.notifyUpdated();
    return finalSongs;
};

const executeScanAndPersistAndroidRoot = async (
    treeUri: string,
    rootFolderName: string,
    displayName: string,
    hooks: AndroidLocalImportHooks,
    options: { reauthorizing?: boolean } = {},
): Promise<ScanAndPersistResult> => {
    const [allSongs, previousSnapshot] = await Promise.all([
        getLocalSongs(),
        getLocalLibrarySnapshot(rootFolderName),
    ]);
    const existingRootSongs = allSongs.filter(song => (
        song.folderName === rootFolderName || Boolean(song.folderName?.startsWith(`${rootFolderName}/`))
    ));
    const existingSongsByPath = new Map(existingRootSongs.map(song => [song.filePath, song]));
    const ignoredFolderPaths = previousSnapshot?.ignoredFolderPaths || [];
    const lyricFormatOrder = useLyricSettingsStore.getState().localLyricFormatOrder;

    const scanResult = await runNativeDirectoryScanWithProgress(
        treeUri, rootFolderName, ignoredFolderPaths, existingRootSongs, hooks,
    );
    const guard = evaluateScanProtectionAndRemovals(
        rootFolderName, existingRootSongs, scanResult, hooks, Boolean(options.reauthorizing),
    );
    if (guard.status === 'early-return') {
        return guard.result;
    }

    const preparedTracks = await prepareScannedTracks(
        treeUri, scanResult, existingRootSongs, existingSongsByPath,
        guard.keptUnreadableSongIds, previousSnapshot, lyricFormatOrder, hooks,
    );
    const finalSongs = await persistScanOutcome({
        treeUri,
        rootFolderName,
        displayName,
        ignoredFolderPaths,
        lyricFormatOrder,
        scanResult,
        previousSnapshot,
        unreadablePaths: guard.unreadablePaths,
        keptUnreadableSongs: guard.keptUnreadableSongs,
        removedSongs: guard.removedSongs,
        preparedTracks,
        hooks,
    });
    return { songs: finalSongs };
};

// Deduplicate identical in-flight root scans and serialize differing scans of the same rootFolderName.
export const scanAndPersistAndroidRoot = (
    treeUri: string,
    rootFolderName: string,
    displayName: string,
    hooks: AndroidLocalImportHooks,
    options: { reauthorizing?: boolean } = {},
): Promise<ScanAndPersistResult> => {
    const reauthorizing = Boolean(options.reauthorizing);
    const activeScan = inFlightRootScans.get(rootFolderName);
    if (activeScan && activeScan.treeUri === treeUri && activeScan.reauthorizing === reauthorizing) {
        return activeScan.promise;
    }

    const previousScan = pendingRootScans.get(rootFolderName) ?? Promise.resolve();
    const run = () => executeScanAndPersistAndroidRoot(treeUri, rootFolderName, displayName, hooks, options);
    const scanPromise = previousScan.then(run, run);
    const settledTail = scanPromise.catch(() => undefined);
    const entry: InFlightRootScan = { treeUri, reauthorizing, promise: scanPromise };
    inFlightRootScans.set(rootFolderName, entry);
    pendingRootScans.set(rootFolderName, settledTail);

    void settledTail.finally(() => {
        if (inFlightRootScans.get(rootFolderName) === entry) {
            inFlightRootScans.delete(rootFolderName);
        }
        if (pendingRootScans.get(rootFolderName) === settledTail) {
            pendingRootScans.delete(rootFolderName);
        }
    });

    return scanPromise;
};

/** Imports a new SAF folder or rescans an existing Android SAF root folder. */
export const importAndroidLocalFolder = async (
    expectedRootName: string | undefined,
    hooks: AndroidLocalImportHooks,
): Promise<LocalSong[]> => {
    const plugin = getAndroidNativePlugin();
    if (!hasAndroidLocalLibraryBridge() || !plugin) {
        throw new Error('Android SAF local library bridge is unavailable');
    }

    if (expectedRootName) {
        const [allSongs, snapshot] = await Promise.all([
            getLocalSongs(),
            getLocalLibrarySnapshot(expectedRootName),
        ]);
        const treeUri = await resolveAndroidRootTreeUri(expectedRootName, allSongs, snapshot);
        if (!treeUri) {
            throw hooks.createAccessLostError(expectedRootName);
        }
        if (typeof plugin.checkLocalDirectoryPermission === 'function') {
            const permission = await plugin.checkLocalDirectoryPermission({ treeUri });
            if (!permission.granted || !permission.readable) {
                throw hooks.createAccessLostError(expectedRootName);
            }
        }
        const roots = await getAndroidLocalRoots();
        const existingRoot: AndroidLocalRootRecord | undefined = roots[expectedRootName];
        const displayName = existingRoot?.displayName || expectedRootName;
        const result = await scanAndPersistAndroidRoot(treeUri, expectedRootName, displayName, hooks);
        return result.songs;
    }

    if (typeof plugin.pickLocalDirectory !== 'function') {
        throw new Error('Android SAF pickLocalDirectory bridge is unavailable');
    }
    const picked = await plugin.pickLocalDirectory();
    if (picked.status === 'cancelled') {
        return [];
    }
    if (picked.status !== 'selected' || !picked.treeUri || picked.persisted === false) {
        throw new Error(picked.message || 'Android folder permission could not be persisted');
    }

    const [roots, allSongs] = await Promise.all([getAndroidLocalRoots(), getLocalSongs()]);
    const existingByTree = Object.entries(roots).find(([, record]) => record?.treeUri === picked.treeUri);
    let rootFolderName = existingByTree?.[0] || picked.displayName?.trim() || 'Music';

    if (!existingByTree) {
        const existingRootNames = new Set<string>([
            ...Object.keys(roots),
            ...allSongs
                .map(song => resolveLocalSongRootFolderName(song))
                .filter((name): name is string => Boolean(name)),
        ]);
        const baseName = rootFolderName;
        let counter = 1;
        while (existingRootNames.has(rootFolderName)) {
            counter += 1;
            rootFolderName = `${baseName} (${counter})`;
        }
    }

    const result = await scanAndPersistAndroidRoot(
        picked.treeUri,
        rootFolderName,
        picked.displayName?.trim() || rootFolderName,
        hooks,
    );
    return result.songs;
};
