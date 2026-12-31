import { getFromCache, removeCacheEntries, removeFromCache, saveToCache } from './db';
import { createSafeObjectUrl, isBlob } from '../utils/blobGuards';
import {
    clearCoverAssets,
    getCoverAssetUsage,
    readCoverAsset,
    removeCoverAsset,
    writeCoverAsset,
    type BinaryAssetWriteResult,
} from './binaryAssetStore';
import { lyricProxyWebUrl } from './lyricProxy';
import { isCoverFetchedThroughProxy } from '../utils/coverUrl';
import { fetchCoverThroughQueue, type CoverProxyFetchOptions } from '../utils/coverProxyQueue';
import { isElectronRuntime } from '../platform/runtime';

interface StoredCoverDescriptor extends BinaryAssetWriteResult { }

const isStoredCoverDescriptor = (value: unknown): value is StoredCoverDescriptor => {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as Partial<StoredCoverDescriptor>;
    return (candidate.backend === 'opfs' || candidate.backend === 'electron')
        && typeof candidate.mimeType === 'string'
        && typeof candidate.size === 'number'
        && typeof candidate.updatedAt === 'number';
};

const buildCoverRequestUrl = (coverUrl: string): string => {
    if (isElectronRuntime()) return coverUrl;
    // Which hosts send no CORS headers is their picture rules' to say (utils/coverUrl.ts).
    if (!isCoverFetchedThroughProxy(coverUrl)) return coverUrl;
    return lyricProxyWebUrl(coverUrl.replace(/^http:\/\//i, 'https://'));
};

// Also used where a remote cover's bytes are wanted once (a local collection cover taken from a song).
export const fetchCoverBlob = async (coverUrl: string, options: CoverProxyFetchOptions = {}): Promise<Blob> => {
    const response = await fetchCoverThroughQueue(buildCoverRequestUrl(coverUrl), {
        priority: options.priority ?? 'high',
        signal: options.signal,
    });
    if (response.ok === false) throw new Error(`Cover request failed: ${response.status}`);
    return await response.blob();
};

export async function getCachedCoverUrl(cacheKey: string): Promise<string | null> {
    const stored = await getFromCache<unknown>(cacheKey);
    if (isBlob(stored)) {
        const descriptor = await writeCoverAsset(cacheKey, stored).catch(() => null);
        if (!descriptor) {
            return createSafeObjectUrl(stored);
        }
        await saveToCache(cacheKey, descriptor);
        return createSafeObjectUrl(stored);
    }

    if (stored !== null && !isStoredCoverDescriptor(stored)) {
        await removeFromCache(cacheKey);
        await removeCoverAsset(cacheKey);
        return null;
    }

    const cachedCover = await readCoverAsset(cacheKey, isStoredCoverDescriptor(stored) ? stored.mimeType : undefined);
    if (!cachedCover) {
        if (stored) await removeFromCache(cacheKey);
        return null;
    }
    return createSafeObjectUrl(cachedCover);
}

/**
 * Whether a cover is already stored, without minting an object URL to find out.
 *
 * `getCachedCoverUrl` is the wrong question to ask when nothing is going to be displayed: it reads
 * the bytes and hands back a URL that a caller checking for mere existence then has to remember to
 * revoke. Reads the descriptor only, and accepts the legacy raw-Blob shape the same way the reader
 * above does, so a cover written before the asset store existed still counts as cached.
 */
export async function hasCachedCover(cacheKey: string): Promise<boolean> {
    const stored = await getFromCache<unknown>(cacheKey);
    return isBlob(stored) || isStoredCoverDescriptor(stored);
}

export async function loadCachedOrFetchCover(cacheKey: string, coverUrl?: string | null): Promise<string | null> {
    if (!coverUrl) return null;

    try {
        const cachedCoverUrl = await getCachedCoverUrl(cacheKey);
        if (cachedCoverUrl) {
            return cachedCoverUrl;
        }

        const coverBlob = await fetchCoverBlob(coverUrl);
        const descriptor = await writeCoverAsset(cacheKey, coverBlob).catch(() => null);
        if (descriptor) await saveToCache(cacheKey, descriptor);
        return createSafeObjectUrl(coverBlob) || coverUrl;
    } catch (error) {
        console.warn('Failed to cache cover:', error);
        return coverUrl;
    }
}

export async function saveCoverBlob(cacheKey: string, coverBlob: Blob): Promise<void> {
    const descriptor = await writeCoverAsset(cacheKey, coverBlob).catch(() => null);
    if (descriptor) {
        await saveToCache(cacheKey, descriptor);
        return;
    }
    await saveToCache(cacheKey, coverBlob);
}

// Replaces the cached online cover used by local-song playback without changing the audio file.
export async function cacheLocalSongOnlineCover(songId: string, coverUrl: string): Promise<boolean> {
    const cacheKey = `cover_local_${songId}`;
    await removeCachedCover(cacheKey);
    try {
        const descriptor = await writeCoverAsset(cacheKey, await fetchCoverBlob(coverUrl));
        if (!descriptor) return false;
        await saveToCache(cacheKey, descriptor);
        return true;
    } catch (error) {
        console.warn('[LocalMusic] Failed to cache matched cover:', error);
        return false;
    }
}

const COVER_ASSET_REMOVE_CONCURRENCY = 8;

const removeCoverAssetsConcurrently = async (cacheKeys: readonly string[]): Promise<void> => {
    let nextIndex = 0;
    const workerCount = Math.min(COVER_ASSET_REMOVE_CONCURRENCY, cacheKeys.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        while (nextIndex < cacheKeys.length) {
            const key = cacheKeys[nextIndex];
            nextIndex += 1;
            await removeCoverAsset(key);
        }
    }));
};

export async function removeCachedCover(cacheKey: string): Promise<void> {
    await Promise.all([removeFromCache(cacheKey), removeCoverAsset(cacheKey)]);
}

export async function removeCachedCovers(cacheKeys: readonly string[]): Promise<void> {
    const uniqueKeys = Array.from(new Set(cacheKeys)).filter(Boolean);
    if (uniqueKeys.length === 0) return;
    await Promise.all([
        removeCacheEntries(uniqueKeys).catch((error: unknown) => {
            console.error('[CoverCache] Failed to remove cached covers', error);
        }),
        removeCoverAssetsConcurrently(uniqueKeys),
    ]);
}

export { clearCoverAssets, getCoverAssetUsage };
