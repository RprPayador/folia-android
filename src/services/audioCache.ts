import { getFromCache, hasInCache, removeFromCache } from './db';
import {
  evictOldestAudioCacheBytes,
  pruneAudioCacheToLimit,
  putCacheEntry,
  touchAudioCacheEntry,
} from './repositories/cacheRepository';
import { getElectronBridgeWithMethods, getElectronMethod } from '../platform/runtime';
import { isBlob } from '../utils/blobGuards';
import { useAudioSettingsStore } from '../stores/useAudioSettingsStore';

export const AUDIO_CACHE_TOUCH_THROTTLE_MS = 30_000;
const MAX_TRACKED_TOUCH_KEYS = 512;
const lastAudioTouchAt = new Map<string, number>();
const pendingAudioTouches = new Set<Promise<void>>();

export const resetAudioCacheTouchThrottle = (): void => {
  lastAudioTouchAt.clear();
};

const flushPendingAudioCacheTouches = async (): Promise<void> => {
  if (pendingAudioTouches.size === 0) return;
  await Promise.allSettled([...pendingAudioTouches]);
};

const scheduleAudioCacheTouch = (cacheKey: string, size: number): void => {
  const now = Date.now();
  const previousTouch = lastAudioTouchAt.get(cacheKey);
  if (previousTouch !== undefined && now - previousTouch < AUDIO_CACHE_TOUCH_THROTTLE_MS) {
    return;
  }
  if (lastAudioTouchAt.size >= MAX_TRACKED_TOUCH_KEYS) {
    lastAudioTouchAt.clear();
  }
  lastAudioTouchAt.set(cacheKey, now);

  const touchPromise = touchAudioCacheEntry(cacheKey, now, size)
    .catch((error: unknown) => {
      console.warn(`[AudioCache] Failed to refresh lastAccessedAt for ${cacheKey}`, error);
    })
    .finally(() => {
      pendingAudioTouches.delete(touchPromise);
    });
  pendingAudioTouches.add(touchPromise);
};

const isQuotaExceededError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; code?: unknown; inner?: unknown };
  if (
    candidate.name === 'QuotaExceededError' ||
    candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    candidate.code === 22
  ) {
    return true;
  }
  return candidate.inner ? isQuotaExceededError(candidate.inner) : false;
};

const writeAudioBlobWithQuotaRecovery = async (cacheKey: string, blob: Blob): Promise<boolean> => {
  try {
    await putCacheEntry(cacheKey, blob);
    return true;
  } catch (error) {
    if (!isQuotaExceededError(error)) {
      throw error;
    }
    console.warn(`[AudioCache] IndexedDB quota exceeded while saving ${cacheKey}; evicting oldest audio entries`, error);
    try {
      await flushPendingAudioCacheTouches();
      const targetFreeBytes = Math.max(blob.size * 2, 1);
      const evicted = await evictOldestAudioCacheBytes(targetFreeBytes, { preserveKeys: [cacheKey] });
      if (evicted.evictedKeys.length === 0) {
        console.warn(`[AudioCache] No evictable audio entries available to recover quota for ${cacheKey}`);
        return false;
      }
      await putCacheEntry(cacheKey, blob);
      return true;
    } catch (retryError) {
      console.warn(`[AudioCache] Retry after quota eviction failed for ${cacheKey}; degrading gracefully`, retryError);
      return false;
    }
  }
};

/**
 * The ceiling the desktop and Android/WebView audio cache is pruned back to after each write, in bytes.
 *
 * Read here rather than passed in, because every caller would otherwise have to know about a
 * setting that has nothing to do with the song it is saving. Zero means the listener asked for
 * no ceiling and reaches the main process or Dexie pruner unchanged.
 */
export const cacheLimitBytes = () =>
  useAudioSettingsStore.getState().mediaCacheLimitGb * 1024 * 1024 * 1024;

/**
 * Names the ceiling to the main process on Electron, or immediately prunes the Dexie `audio_*`
 * cache to the ceiling on non-Electron platforms (Android / WebView).
 */
export const announceCacheLimit = async (limitBytesOverride?: number): Promise<void> => {
  const limitBytes = typeof limitBytesOverride === 'number' && Number.isFinite(limitBytesOverride) && limitBytesOverride >= 0
    ? limitBytesOverride
    : cacheLimitBytes();

  const setMediaCacheLimit = getElectronMethod('setMediaCacheLimit');
  if (setMediaCacheLimit) {
    try {
      await setMediaCacheLimit(limitBytes);
    } catch {
      // An older main process without the channel prunes nothing for the source.
    }
    return;
  }

  if (limitBytes <= 0) {
    return;
  }

  try {
    await flushPendingAudioCacheTouches();
    await pruneAudioCacheToLimit(limitBytes);
  } catch (error) {
    console.warn('[AudioCache] Failed to prune Dexie audio cache for updated limit', error);
  }
};

interface ElectronAudioCacheEntry {
  found: boolean;
  data?: Uint8Array | ArrayBuffer | null;
  mimeType?: string | null;
}

const getElectronAudioCacheBridge = () => getElectronBridgeWithMethods(
  'getAudioCache',
  'hasAudioCache',
  'saveAudioCache',
);

const toBlob = (entry: ElectronAudioCacheEntry): Blob | null => {
  if (!entry.found || !entry.data) {
    return null;
  }

  const mimeType = entry.mimeType || 'audio/mpeg';
  const blobData = entry.data instanceof ArrayBuffer ? entry.data : new Uint8Array(entry.data);
  return new Blob([blobData], { type: mimeType });
};

export async function getCachedAudioBlob(cacheKey: string): Promise<Blob | null> {
  const electronBridge = getElectronAudioCacheBridge();
  if (electronBridge) {
    const electronEntry = await electronBridge.getAudioCache(cacheKey);
    const electronBlob = toBlob(electronEntry);
    if (electronBlob) {
      return electronBlob;
    }
  }

  const indexedDbValue = await getFromCache<unknown>(cacheKey);
  if (!isBlob(indexedDbValue)) {
    if (indexedDbValue != null) {
      await removeFromCache(cacheKey);
    }
    return null;
  }
  const indexedDbBlob = indexedDbValue;

  if (getElectronAudioCacheBridge()) {
    try {
      await saveAudioBlob(cacheKey, indexedDbBlob);
      await removeFromCache(cacheKey);
    } catch (error) {
      console.warn('[AudioCache] Failed to migrate IndexedDB audio cache to Electron file cache', error);
    }
  } else {
    scheduleAudioCacheTouch(cacheKey, indexedDbBlob.size);
  }

  return indexedDbBlob;
}

export async function hasCachedAudio(cacheKey: string): Promise<boolean> {
  const electronBridge = getElectronAudioCacheBridge();
  if (electronBridge) {
    const existsInElectronCache = await electronBridge.hasAudioCache(cacheKey);
    if (existsInElectronCache) {
      return true;
    }
  }

  return await hasInCache(cacheKey);
}

/**
 * Notified after bytes land in the media cache, with the key they landed under.
 *
 * Separation is what this exists for. It is allowed to read cached bytes and never to download any,
 * and for an online track the cache is EMPTY at the moment it is asked: separation is requested when
 * a track starts, and the file only arrives when analysis downloads it seconds later. Left to guess,
 * it read the empty cache, gave up for good, and the blend fell back to the master crossfade while
 * the bytes sat on disk from four seconds later onwards. See `parked` in stems.ts.
 */
const cacheWriteListeners = new Set<(cacheKey: string, keptUrl?: string) => void>();

/** Subscribe to media-cache writes. Returns the unsubscribe. */
export function onAudioCached(listener: (cacheKey: string, keptUrl?: string) => void): () => void {
  cacheWriteListeners.add(listener);
  return () => { cacheWriteListeners.delete(listener); };
}

/**
 * Tells the subscribers that a song's bytes are now on this machine, under `cacheKey`.
 *
 * Called by the write below, and by whoever had a provider keep a song in a cache of its own
 * (`keepProviderSongAudio`): to a waiting separation the two are the same news. A song kept by
 * its provider is not in the media cache: it is read by the URL it plays from, so that URL is
 * handed over as `keptUrl`.
 */
export function notifyAudioCached(cacheKey: string, keptUrl?: string): void {
  // Over a copy: a listener that throws must not fail a write that has already happened, and one
  // that unsubscribes itself must not disturb the iteration it is inside.
  for (const listener of [...cacheWriteListeners]) {
    try {
      listener(cacheKey, keptUrl);
    } catch (error) {
      console.warn('[AudioCache] a cache-write listener threw', error);
    }
  }
}

export async function saveAudioBlob(cacheKey: string, blob: Blob): Promise<void> {
  if (!isBlob(blob)) {
    throw new TypeError('Audio cache only accepts Blob values');
  }
  const electronBridge = getElectronAudioCacheBridge();
  if (electronBridge) {
    const buffer = await blob.arrayBuffer();
    await electronBridge.saveAudioCache(cacheKey, buffer, blob.type || 'audio/mpeg', cacheLimitBytes());
  } else {
    const limitBytes = cacheLimitBytes();
    if (limitBytes > 0 && blob.size > limitBytes) {
      console.warn(
        `[AudioCache] Skipping cache write for ${cacheKey}: blob size (${blob.size} bytes) exceeds limit (${limitBytes} bytes)`,
      );
      return;
    }

    lastAudioTouchAt.delete(cacheKey);
    const saved = await writeAudioBlobWithQuotaRecovery(cacheKey, blob);
    if (!saved) {
      return;
    }

    if (limitBytes > 0) {
      await flushPendingAudioCacheTouches();
      await pruneAudioCacheToLimit(limitBytes, { preserveKeys: [cacheKey] });
    }
  }

  // After the write.
  notifyAudioCached(cacheKey);
}

/**
 * Deletes the audio stored under `cacheKey`, from the desktop cache and from IndexedDB, but only
 * while it is the file that was read: `size` bytes. A file written there since (by the end-of-song
 * writer, while the caller measured the old one) is left. Resolves to whether anything was deleted.
 */
export async function removeAudioBlob(cacheKey: string, size: number): Promise<boolean> {
  let removed = false;
  const electronBridge = getElectronAudioCacheBridge();
  if (electronBridge) {
    removed = await electronBridge.removeAudioCache(cacheKey, size);
  }
  const stored = await getFromCache<unknown>(cacheKey);
  if (isBlob(stored) && stored.size === size) {
    await removeFromCache(cacheKey);
    lastAudioTouchAt.delete(cacheKey);
    removed = true;
  }
  return removed;
}
