import type { LocalSong } from '../../types';
import { getAndroidNativePlugin, hasAndroidLocalLibraryBridge } from '../../platform/runtime';
import {
    deleteLocalLibrarySnapshot,
    deleteLocalLibrarySnapshots,
    getLocalLibrarySnapshot,
    getLocalSongs,
} from '../db';
import { resolveLocalSongRootFolderName } from '../localMusic/pathAndSnapshot';
import { getAndroidLocalRoots, updateAndroidLocalRoots } from './rootRegistry';
import { scanAndPersistAndroidRoot } from './scanOrchestrator';
import type {
    AndroidLocalImportHooks,
    AndroidLocalReauthorizeResult,
    AndroidLocalRootAccess,
    AndroidLocalRootRecord,
    AndroidLocalRootsMap,
    ScanAndPersistResult,
} from './types';

// SAF permission probing, in-place root reauthorization, and unused root/snapshot cleanup.

const releaseTreeUriIfUnreferenced = async (
    treeUri: string,
    roots: AndroidLocalRootsMap,
    contextLabel: string,
): Promise<void> => {
    const stillReferenced = Object.values(roots).some(record => record?.treeUri === treeUri);
    if (stillReferenced) return;
    try {
        await getAndroidNativePlugin()?.releaseLocalDirectory?.({ treeUri });
    } catch (error) {
        console.warn(`[AndroidLocalMusic] Failed to release SAF tree permission for "${contextLabel}":`, error);
    }
};

/** Probes SAF permission health for each imported Android local root. */
export const probeAndroidLocalRootAccess = async (
    songs: readonly LocalSong[],
): Promise<Array<{ rootFolderName: string; songCount: number; access: AndroidLocalRootAccess }>> => {
    const plugin = getAndroidNativePlugin();
    const roots = await getAndroidLocalRoots();
    const songCounts = new Map<string, number>();
    const treeUriByRoot = new Map<string, string>();
    for (const song of songs) {
        const root = resolveLocalSongRootFolderName(song);
        if (!root) continue;
        songCounts.set(root, (songCounts.get(root) ?? 0) + 1);
        if (song.androidTreeUri && !treeUriByRoot.has(root)) {
            treeUriByRoot.set(root, song.androidTreeUri);
        }
    }

    return await Promise.all(Array.from(songCounts, async ([rootFolderName, songCount]) => {
        const rootRecord: AndroidLocalRootRecord | undefined = roots[rootFolderName];
        const treeUri = rootRecord?.treeUri || treeUriByRoot.get(rootFolderName);
        if (!treeUri) {
            return { rootFolderName, songCount, access: 'missing' as const };
        }
        if (!plugin || typeof plugin.checkLocalDirectoryPermission !== 'function') {
            return { rootFolderName, songCount, access: 'dead' as const };
        }
        try {
            const permission = await plugin.checkLocalDirectoryPermission({ treeUri });
            return {
                rootFolderName,
                songCount,
                access: permission.granted && permission.readable ? 'ok' as const : 'dead' as const,
            };
        } catch (error) {
            console.warn(`[AndroidLocalMusic] Failed to probe SAF access for "${rootFolderName}":`, error);
            return { rootFolderName, songCount, access: 'dead' as const };
        }
    }));
};

/** Prompts the user to re-pick a revoked Android SAF root and rescans it in place. */
export const reauthorizeAndroidLocalRoot = async (
    rootFolderName: string,
    hooks: AndroidLocalImportHooks,
): Promise<AndroidLocalReauthorizeResult> => {
    const plugin = getAndroidNativePlugin();
    if (!hasAndroidLocalLibraryBridge() || !plugin || typeof plugin.pickLocalDirectory !== 'function') {
        return 'failed';
    }
    const picked = await plugin.pickLocalDirectory();
    if (picked.status === 'cancelled') return 'cancelled';
    if (picked.status !== 'selected' || !picked.treeUri || picked.persisted === false) return 'failed';

    const rootsBefore = await getAndroidLocalRoots();
    const previousTreeUri = rootsBefore[rootFolderName]?.treeUri;

    let result: ScanAndPersistResult;
    try {
        result = await scanAndPersistAndroidRoot(
            picked.treeUri,
            rootFolderName,
            picked.displayName?.trim() || rootFolderName,
            hooks,
            { reauthorizing: true },
        );
    } catch (error) {
        const currentRoots = await getAndroidLocalRoots();
        await releaseTreeUriIfUnreferenced(picked.treeUri, currentRoots, rootFolderName);
        throw error;
    }
    if (result.mismatch) {
        const currentRoots = await getAndroidLocalRoots();
        await releaseTreeUriIfUnreferenced(picked.treeUri, currentRoots, rootFolderName);
        return 'mismatch';
    }
    if (previousTreeUri && previousTreeUri !== picked.treeUri) {
        const rootsAfter = await getAndroidLocalRoots();
        await releaseTreeUriIfUnreferenced(previousTreeUri, rootsAfter, rootFolderName);
    }
    return 'restored';
};

/** Removes a root record from Android SAF persistence and releases the OS grant if unused. */
export const releaseAndroidLocalRoot = async (rootFolderName: string): Promise<void> => {
    const removal = await updateAndroidLocalRoots((roots) => {
        const removed: AndroidLocalRootRecord | undefined = roots[rootFolderName];
        if (!removed) {
            return { roots, changed: false, result: null };
        }
        const remainingRoots: AndroidLocalRootsMap = Object.fromEntries(
            Object.entries(roots).filter(([key]) => key !== rootFolderName),
        );
        return { roots: remainingRoots, changed: true, result: { removed, remainingRoots } };
    });
    if (!removal) return;

    await releaseTreeUriIfUnreferenced(removal.removed.treeUri, removal.remainingRoots, rootFolderName);
};

/** Cleans up unused Android SAF root records and their snapshots in a single library scan after songs are deleted. */
export const cleanupAndroidLocalRootsIfUnused = async (rootFolderNames: Iterable<string>): Promise<void> => {
    const uniqueRoots = Array.from(new Set(rootFolderNames)).filter(Boolean);
    if (uniqueRoots.length === 0) return;

    const snapshots = await Promise.all(uniqueRoots.map(root => getLocalLibrarySnapshot(root)));
    const candidateRoots = uniqueRoots.filter((_, index) => !snapshots[index]?.ignoredFolderPaths?.length);
    if (candidateRoots.length === 0) return;

    let allSongs: LocalSong[];
    try {
        allSongs = await getLocalSongs();
    } catch (error) {
        console.warn(`[AndroidLocalMusic] Skipping SAF root cleanup for "${candidateRoots.join(', ')}" because local songs could not be read:`, error);
        return;
    }

    const usedRoots = new Set<string>();
    for (const song of allSongs) {
        const songRoot = resolveLocalSongRootFolderName(song);
        if (songRoot) usedRoots.add(songRoot);
    }

    const unusedRoots = candidateRoots.filter(root => !usedRoots.has(root));
    if (unusedRoots.length === 0) return;

    const unusedRootSet = new Set(unusedRoots);
    const releaseRoots = async (): Promise<void> => {
        const removal = await updateAndroidLocalRoots((roots) => {
            const removedEntries: Array<{ rootFolderName: string; treeUri: string }> = [];
            for (const rootFolderName of unusedRoots) {
                const record: AndroidLocalRootRecord | undefined = roots[rootFolderName];
                if (record) {
                    removedEntries.push({ rootFolderName, treeUri: record.treeUri });
                }
            }
            if (removedEntries.length === 0) {
                return { roots, changed: false, result: null };
            }
            const remainingRoots: AndroidLocalRootsMap = Object.fromEntries(
                Object.entries(roots).filter(([key]) => !unusedRootSet.has(key)),
            );
            return { roots: remainingRoots, changed: true, result: { removedEntries, remainingRoots } };
        });
        if (!removal) return;

        const seenTreeUris = new Set<string>();
        for (const entry of removal.removedEntries) {
            if (seenTreeUris.has(entry.treeUri)) continue;
            seenTreeUris.add(entry.treeUri);
            await releaseTreeUriIfUnreferenced(entry.treeUri, removal.remainingRoots, entry.rootFolderName);
        }
    };

    const removeSnapshots = unusedRoots.length === 1
        ? deleteLocalLibrarySnapshot(unusedRoots[0])
        : deleteLocalLibrarySnapshots(unusedRoots);

    await Promise.all([
        releaseRoots(),
        removeSnapshots,
    ]);
};

/** Cleans up an unused Android SAF root record and its snapshot after songs are deleted. */
export const cleanupAndroidLocalRootIfUnused = async (rootFolderName: string): Promise<void> => {
    await cleanupAndroidLocalRootsIfUnused([rootFolderName]);
};
