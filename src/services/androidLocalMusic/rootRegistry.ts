import type { LocalLibrarySnapshot, LocalSong } from '../../types';
import { getFromCache, saveToCache } from '../db';
import { resolveLocalSongRootFolderName } from '../localMusic/pathAndSnapshot';
import {
    ANDROID_LOCAL_ROOTS_CACHE_KEY,
    type AndroidLocalRootRecord,
    type AndroidLocalRootsMap,
} from './types';

// Persisted Android SAF root registry cache access and serialized read-modify-write mutations.

let pendingAndroidLocalRootsMutation: Promise<unknown> = Promise.resolve();

export const getAndroidLocalRoots = async (): Promise<AndroidLocalRootsMap> => {
    try {
        const cached = await getFromCache<AndroidLocalRootsMap>(ANDROID_LOCAL_ROOTS_CACHE_KEY);
        return cached && typeof cached === 'object' ? { ...cached } : {};
    } catch (error) {
        console.warn('[AndroidLocalMusic] Failed to read persisted Android SAF roots:', error);
        return {};
    }
};

export const saveAndroidLocalRoots = async (roots: AndroidLocalRootsMap): Promise<void> => {
    await saveToCache(ANDROID_LOCAL_ROOTS_CACHE_KEY, roots);
};

// Serialize read-modify-write mutations to the single android_local_roots cache entry.
export const updateAndroidLocalRoots = <T>(
    updater: (roots: AndroidLocalRootsMap) => { roots: AndroidLocalRootsMap; changed: boolean; result: T },
): Promise<T> => {
    const run = async (): Promise<T> => {
        const currentRoots = await getAndroidLocalRoots();
        const { roots: nextRoots, changed, result } = updater(currentRoots);
        if (changed) {
            await saveAndroidLocalRoots(nextRoots);
        }
        return result;
    };
    const next = pendingAndroidLocalRootsMutation.then(run, run);
    pendingAndroidLocalRootsMutation = next.catch(() => undefined);
    return next;
};

export const resolveAndroidRootTreeUri = async (
    rootFolderName: string,
    existingSongs?: readonly LocalSong[],
    snapshot?: LocalLibrarySnapshot | null,
): Promise<string | null> => {
    const roots = await getAndroidLocalRoots();
    const record: AndroidLocalRootRecord | undefined = roots[rootFolderName];
    if (record?.treeUri) return record.treeUri;
    if (snapshot?.androidTreeUri) return snapshot.androidTreeUri;
    const songWithTree = existingSongs?.find(
        song => resolveLocalSongRootFolderName(song) === rootFolderName && song.androidTreeUri,
    );
    return songWithTree?.androidTreeUri ?? null;
};
