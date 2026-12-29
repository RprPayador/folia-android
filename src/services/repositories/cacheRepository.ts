import type { Table } from 'dexie';
import { isBeatGridKey, isDrumHitsKey, isVocalEnvelopeKey } from '../analysis/beatGridKeys';
import {
  appDatabase,
  LEGACY_LOCAL_AUDIO_CACHE_CLEANUP_MARKER_KEY,
  LOCAL_LIBRARY_ARTIST_SPLIT_MARKER_KEY,
  LOCAL_LIBRARY_BOOTSTRAP_MARKER_KEY,
  type StoredCacheEntry,
} from '../appDatabase';
import {
  countCacheEntry,
  emptyCacheUsage,
  matchesCategory,
  USER_CACHE_KEYS,
  type CacheUsage,
} from './cacheUsage';

// src/services/repositories/cacheRepository.ts
// Centralizes cache routing, legacy user-cache migration, prefix operations, cleanup, and usage metrics.

export type CacheCategory = 'playlist' | 'lyrics' | 'cover' | 'media' | 'analysis' | 'volumeBalance';
export type CacheTableName = 'api_cache' | 'user_cache' | 'media_cache' | 'metadata_cache';

const CACHE_TABLE_NAMES: CacheTableName[] = [
  'api_cache',
  'user_cache',
  'media_cache',
  'metadata_cache',
];

export const getCacheTableName = (key: string): CacheTableName => {
  if (USER_CACHE_KEYS.has(key) || (key.startsWith('online_provider_') && key.includes('_user_'))) return 'user_cache';
  if (key === 'last_song' || key === 'last_queue' || key === 'last_theme') return 'api_cache';
  if (key.startsWith('audio_') || key.startsWith('cover_')) return 'media_cache';
  if (
    key.startsWith('automix_profile_') ||
    key.startsWith('volume_balance_') ||
    isBeatGridKey(key) ||
    isDrumHitsKey(key) ||
    isVocalEnvelopeKey(key) ||
    key.startsWith('lyric_') ||
    key.startsWith('theme_') ||
    key.startsWith('replayGain_') ||
    key.startsWith('audioLevel_') ||
    key.startsWith('playlist_tracks_') ||
    key.startsWith('playlist_detail_') ||
    (key.startsWith('online_provider_') && (key.includes('_playlist_tracks_') || key.includes('_playlist_detail_')))
  ) return 'metadata_cache';
  return 'api_cache';
};

/**
 * Keys written to the `api_cache` fall-through before their prefix was registered above, and so
 * not in the table `getCacheTableName` now resolves for them.
 *
 * Deliberately a list rather than "check api_cache on every miss": a miss is the ordinary case for
 * covers and lyrics, and a blanket fallback would put a second lookup on all of them.
 */
const movedOutOfApiCache = (key: string): boolean =>
  USER_CACHE_KEYS.has(key) || key.startsWith('automix_profile_');

const AUDIO_CACHE_KEY_PREFIX = 'audio_';

export interface AudioCachePruneResult {
  evictedKeys: string[];
  evictedBytes: number;
  remainingBytes: number;
}

export interface AudioCachePruneOptions {
  preserveKeys?: readonly string[];
}

interface AudioCacheMetadataRow {
  key: string;
  size: number;
  lastAccessedAt: number;
}

const isAudioCacheKey = (key: string): boolean => key.startsWith(AUDIO_CACHE_KEY_PREFIX);

const resolveBlobSize = (data: unknown): number => (
  typeof Blob !== 'undefined' && data instanceof Blob ? data.size : 0
);

const resolveAudioEntrySize = (entry: StoredCacheEntry): number => {
  if (typeof entry.size === 'number' && Number.isFinite(entry.size) && entry.size >= 0) {
    return entry.size;
  }
  return resolveBlobSize(entry.data);
};

const resolveAudioLastAccessedAt = (entry: StoredCacheEntry): number => {
  if (typeof entry.lastAccessedAt === 'number' && Number.isFinite(entry.lastAccessedAt)) {
    return entry.lastAccessedAt;
  }
  return Number.isFinite(entry.timestamp) ? entry.timestamp : 0;
};

export interface CacheEntryValue<T = unknown> {
  key: string;
  data: T;
  timestamp: number;
}

const getTable = (name: CacheTableName): Table<StoredCacheEntry, string> => appDatabase[name];

const buildStoredCacheEntry = (key: string, data: unknown, now: number): StoredCacheEntry => {
  const entry: StoredCacheEntry = { key, data, timestamp: now };
  if (isAudioCacheKey(key)) {
    entry.size = resolveBlobSize(data);
    entry.lastAccessedAt = now;
  }
  return entry;
};

export const putCacheEntry = async (key: string, data: unknown): Promise<void> => {
  const now = Date.now();
  await getTable(getCacheTableName(key)).put(buildStoredCacheEntry(key, data, now));
};

/** Writes multiple cache entries grouped by target table using bulkPut, preserving audio metadata semantics. */
export const putCacheEntries = async (
  entries: ReadonlyArray<{ key: string; data: unknown }>,
): Promise<void> => {
  if (entries.length === 0) return;

  const now = Date.now();
  const grouped = new Map<CacheTableName, StoredCacheEntry[]>();
  entries.forEach(({ key, data }) => {
    const tableName = getCacheTableName(key);
    const bucket = grouped.get(tableName);
    const stored = buildStoredCacheEntry(key, data, now);
    if (bucket) {
      bucket.push(stored);
    } else {
      grouped.set(tableName, [stored]);
    }
  });

  const tableEntries = Array.from(grouped.entries());
  if (tableEntries.length === 1) {
    const [tableName, rows] = tableEntries[0];
    await getTable(tableName).bulkPut(rows);
    return;
  }

  await appDatabase.transaction(
    'rw',
    tableEntries.map(([tableName]) => getTable(tableName)),
    async () => {
      await Promise.all(tableEntries.map(([tableName, rows]) => getTable(tableName).bulkPut(rows)));
    },
  );
};

/** Refreshes an existing `audio_*` entry's LRU timestamp (and backfills `size` when supplied). */
export const touchAudioCacheEntry = async (
  key: string,
  accessedAt: number = Date.now(),
  size?: number,
): Promise<void> => {
  if (!isAudioCacheKey(key)) return;
  const patch: Partial<StoredCacheEntry> = {
    lastAccessedAt: Number.isFinite(accessedAt) ? accessedAt : Date.now(),
  };
  if (typeof size === 'number' && Number.isFinite(size) && size >= 0) {
    patch.size = size;
  }
  await appDatabase.media_cache.update(key, patch);
};

const collectAudioCacheMetadata = async (): Promise<AudioCacheMetadataRow[]> => {
  const rows: AudioCacheMetadataRow[] = [];
  // Cursor iteration keeps only lightweight metadata in memory and never touches `cover_*` entries.
  await appDatabase.media_cache
    .where('key')
    .startsWith(AUDIO_CACHE_KEY_PREFIX)
    .each(entry => {
      if (!isAudioCacheKey(entry.key)) return;
      rows.push({
        key: entry.key,
        size: resolveAudioEntrySize(entry),
        lastAccessedAt: resolveAudioLastAccessedAt(entry),
      });
    });
  return rows;
};

const sortLruOldestFirst = (rows: AudioCacheMetadataRow[]): AudioCacheMetadataRow[] => (
  rows.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt || a.key.localeCompare(b.key))
);

let audioPruneQueue: Promise<void> = Promise.resolve();
let inFlightLimitPrune: { limitBytes: number; promise: Promise<AudioCachePruneResult> } | null = null;

const enqueueAudioPrune = <T>(task: () => Promise<T>): Promise<T> => {
  const run = audioPruneQueue.then(task, task);
  audioPruneQueue = run.then(() => undefined, () => undefined);
  return run;
};

const runPruneAudioCacheToLimit = async (
  limitBytes: number,
  options?: AudioCachePruneOptions,
): Promise<AudioCachePruneResult> => {
  const rows = await collectAudioCacheMetadata();
  let remainingBytes = rows.reduce((sum, row) => sum + row.size, 0);
  if (remainingBytes <= limitBytes) {
    return { evictedKeys: [], evictedBytes: 0, remainingBytes };
  }

  const preserved = new Set(options?.preserveKeys ?? []);
  const ordered = sortLruOldestFirst(rows);
  const candidates = [
    ...ordered.filter(row => !preserved.has(row.key)),
    ...ordered.filter(row => preserved.has(row.key)),
  ];

  const evictedKeys: string[] = [];
  let evictedBytes = 0;
  for (const row of candidates) {
    if (remainingBytes <= limitBytes) break;
    if (!isAudioCacheKey(row.key)) continue;
    evictedKeys.push(row.key);
    evictedBytes += row.size;
    remainingBytes -= row.size;
  }

  if (evictedKeys.length > 0) {
    await appDatabase.media_cache.bulkDelete(evictedKeys);
  }

  return { evictedKeys, evictedBytes, remainingBytes: Math.max(0, remainingBytes) };
};

/**
 * Enforces an LRU byte budget across `audio_*` entries in `media_cache` only.
 * A limit of `0` (or non-positive / non-finite) means unbounded and skips pruning.
 */
export const pruneAudioCacheToLimit = async (
  limitBytes: number,
  options?: AudioCachePruneOptions,
): Promise<AudioCachePruneResult> => {
  if (!Number.isFinite(limitBytes) || limitBytes <= 0) {
    return { evictedKeys: [], evictedBytes: 0, remainingBytes: 0 };
  }

  const hasPreserveKeys = Boolean(options?.preserveKeys && options.preserveKeys.length > 0);
  if (!hasPreserveKeys && inFlightLimitPrune && inFlightLimitPrune.limitBytes === limitBytes) {
    return inFlightLimitPrune.promise;
  }

  const promise = enqueueAudioPrune(() => runPruneAudioCacheToLimit(limitBytes, options));
  if (!hasPreserveKeys) {
    inFlightLimitPrune = { limitBytes, promise };
    void promise.finally(() => {
      if (inFlightLimitPrune?.promise === promise) {
        inFlightLimitPrune = null;
      }
    });
  }
  return promise;
};

/**
 * Aggressively evicts oldest `audio_*` entries until at least `targetFreeBytes` are reclaimed.
 * Used as a recovery path when IndexedDB throws `QuotaExceededError`.
 */
export const evictOldestAudioCacheBytes = async (
  targetFreeBytes: number,
  options?: AudioCachePruneOptions,
): Promise<AudioCachePruneResult> => {
  if (!Number.isFinite(targetFreeBytes) || targetFreeBytes <= 0) {
    return { evictedKeys: [], evictedBytes: 0, remainingBytes: 0 };
  }

  return enqueueAudioPrune(async () => {
    const rows = await collectAudioCacheMetadata();
    let remainingBytes = rows.reduce((sum, row) => sum + row.size, 0);
    const preserved = new Set(options?.preserveKeys ?? []);
    const ordered = sortLruOldestFirst(rows).filter(row => !preserved.has(row.key));

    const evictedKeys: string[] = [];
    let evictedBytes = 0;
    for (const row of ordered) {
      if (evictedBytes >= targetFreeBytes) break;
      if (!isAudioCacheKey(row.key)) continue;
      evictedKeys.push(row.key);
      evictedBytes += row.size;
      remainingBytes -= row.size;
    }

    if (evictedKeys.length > 0) {
      await appDatabase.media_cache.bulkDelete(evictedKeys);
    }

    return { evictedKeys, evictedBytes, remainingBytes: Math.max(0, remainingBytes) };
  });
};

export const hasCacheEntry = async (key: string): Promise<boolean> => {
  const tableName = getCacheTableName(key);
  if ((await getTable(tableName).where('key').equals(key).count()) > 0) return true;
  if (tableName === 'api_cache' || !movedOutOfApiCache(key)) return false;
  return (await appDatabase.api_cache.where('key').equals(key).count()) > 0;
};

export const readCacheEntry = async <T>(key: string): Promise<T | null> => {
  const tableName = getCacheTableName(key);
  const entry = await getTable(tableName).get(key);
  if (entry) return entry.data as T;

  // Found where it used to live and moved on the way past. That is the whole migration: no version
  // bump, no startup sweep, and a key nobody reads again is still cleared with its category like
  // any other, because clearing scans every table.
  if (tableName === 'api_cache' || !movedOutOfApiCache(key)) return null;
  const legacy = await appDatabase.api_cache.get(key);
  if (!legacy) return null;

  const table = getTable(tableName);
  await appDatabase.transaction('rw', table, appDatabase.api_cache, async () => {
    await table.put({ ...legacy, timestamp: Date.now() });
    await appDatabase.api_cache.delete(key);
  });
  return legacy.data as T;
};

// Only the rows with the prefix are read. It used to load every row of every table and filter them
// on the page, which on a used install is the same tens of megabytes counting the cache reads; the
// theme sync asks for one prefix this way.
export const readCacheEntriesByPrefix = <T>(prefix: string) =>
  readCacheEntriesByKey<T>(key => key.startsWith(prefix));

/**
 * Reads only the entries whose key passes `predicate`, listing primary keys first so rows that
 * do not match are never deserialized. Loading every row of every table, media blobs included, is
 * too heavy for a scan that runs over a whole library.
 *
 * The matching rows are read ROWS_PER_READ at a time, with a turn of the event loop between reads:
 * the lyric export reads every `lyric_` row, and on a used install (536 rows, 17.9 MB) one bulkGet
 * of them all held the page for up to 58 ms; fifty at a time, for 7-11 ms, in the same total time.
 */
const ROWS_PER_READ = 50;

export const readCacheEntriesByKey = async <T>(
  predicate: (key: string) => boolean,
  tableNames: CacheTableName[] = CACHE_TABLE_NAMES,
): Promise<Array<{ key: string; data: T; timestamp: number }>> => {
  const perTable = await Promise.all(tableNames.map(async name => {
    const table = getTable(name);
    const keys = (await table.toCollection().primaryKeys()).map(String).filter(predicate);
    const rows: StoredCacheEntry[] = [];
    for (let start = 0; start < keys.length; start += ROWS_PER_READ) {
      if (start > 0) await new Promise(resolve => setTimeout(resolve, 0));
      const read = await table.bulkGet(keys.slice(start, start + ROWS_PER_READ));
      read.forEach(row => { if (row) rows.push(row); });
    }
    return rows;
  }));
  const byKey = new Map<string, { key: string; data: T; timestamp: number }>();
  perTable.flat().forEach(entry => {
    byKey.set(entry.key, {
      key: entry.key,
      data: entry.data as T,
      timestamp: typeof entry.timestamp === 'number' ? entry.timestamp : 0,
    });
  });
  return Array.from(byKey.values());
};

/**
 * Lists primary keys matching `prefix` on the specified cache tables without deserializing row payloads.
 */
export const readCacheKeysByPrefix = async (
  prefix: string,
  tableNames: CacheTableName[] = CACHE_TABLE_NAMES,
): Promise<string[]> => {
  if (tableNames.length === 0) return [];
  const perTable = await Promise.all(
    tableNames.map(name => getTable(name).where('key').startsWith(prefix).primaryKeys()),
  );
  return Array.from(new Set(perTable.flat().map(String)));
};

/**
 * Reads multiple cache entries by exact key, grouped by target table and chunked with event-loop yields.
 * Preserves legacy `movedOutOfApiCache` lookup and migration semantics.
 */
export const readCacheEntriesByKeys = async <T>(
  keys: readonly string[],
): Promise<Map<string, CacheEntryValue<T>>> => {
  const result = new Map<string, CacheEntryValue<T>>();
  if (keys.length === 0) return result;

  const uniqueKeys = Array.from(new Set(keys));
  const grouped = new Map<CacheTableName, string[]>();
  uniqueKeys.forEach((key) => {
    const tableName = getCacheTableName(key);
    const bucket = grouped.get(tableName);
    if (bucket) {
      bucket.push(key);
    } else {
      grouped.set(tableName, [key]);
    }
  });

  const legacyCandidates: Array<{ key: string; targetTableName: CacheTableName }> = [];
  await Promise.all(Array.from(grouped.entries()).map(async ([tableName, tableKeys]) => {
    const table = getTable(tableName);
    for (let start = 0; start < tableKeys.length; start += ROWS_PER_READ) {
      if (start > 0) await new Promise(resolve => setTimeout(resolve, 0));
      const batchKeys = tableKeys.slice(start, start + ROWS_PER_READ);
      const rows = await table.bulkGet(batchKeys);
      batchKeys.forEach((key, index) => {
        const row = rows[index];
        if (row) {
          result.set(row.key, {
            key: row.key,
            data: row.data as T,
            timestamp: typeof row.timestamp === 'number' ? row.timestamp : 0,
          });
        } else if (tableName !== 'api_cache' && movedOutOfApiCache(key)) {
          legacyCandidates.push({ key, targetTableName: tableName });
        }
      });
    }
  }));

  if (legacyCandidates.length > 0) {
    const legacyTargetByKey = new Map(legacyCandidates.map(item => [item.key, item.targetTableName]));
    const legacyKeys = legacyCandidates.map(item => item.key);
    const toMigrateByTable = new Map<CacheTableName, StoredCacheEntry[]>();
    const migratedKeys: string[] = [];
    const now = Date.now();

    for (let start = 0; start < legacyKeys.length; start += ROWS_PER_READ) {
      if (start > 0) await new Promise(resolve => setTimeout(resolve, 0));
      const batchKeys = legacyKeys.slice(start, start + ROWS_PER_READ);
      const rows = await appDatabase.api_cache.bulkGet(batchKeys);
      rows.forEach((legacy) => {
        if (!legacy) return;
        const targetTableName = legacyTargetByKey.get(legacy.key);
        if (!targetTableName) return;
        result.set(legacy.key, {
          key: legacy.key,
          data: legacy.data as T,
          timestamp: typeof legacy.timestamp === 'number' ? legacy.timestamp : 0,
        });
        migratedKeys.push(legacy.key);
        const migratedEntry: StoredCacheEntry = { ...legacy, timestamp: now };
        const bucket = toMigrateByTable.get(targetTableName);
        if (bucket) {
          bucket.push(migratedEntry);
        } else {
          toMigrateByTable.set(targetTableName, [migratedEntry]);
        }
      });
    }

    if (migratedKeys.length > 0) {
      const targetTableEntries = Array.from(toMigrateByTable.entries());
      await appDatabase.transaction(
        'rw',
        [appDatabase.api_cache, ...targetTableEntries.map(([tableName]) => getTable(tableName))],
        async () => {
          await Promise.all(
            targetTableEntries.map(([tableName, rows]) => getTable(tableName).bulkPut(rows)),
          );
          await appDatabase.api_cache.bulkDelete(migratedKeys);
        },
      );
    }
  }

  return result;
};

export const getCacheKeysByPrefix = async (prefixes: string[]): Promise<string[]> => {
  if (prefixes.length === 0) return [];
  const entries = await Promise.all(CACHE_TABLE_NAMES.map(name => getTable(name).toCollection().primaryKeys()));
  return Array.from(new Set(entries.flat().map(String).filter(key => prefixes.some(prefix => key.startsWith(prefix)))));
};

export const removeCacheEntries = async (keys: string[]): Promise<void> => {
  if (keys.length === 0) return;
  await appDatabase.transaction('rw', CACHE_TABLE_NAMES, async () => {
    await Promise.all(CACHE_TABLE_NAMES.map(name => getTable(name).bulkDelete(keys)));
  });
};

export const removeCacheEntriesByPrefix = async (prefixes: string[]): Promise<void> => {
  await removeCacheEntries(await getCacheKeysByPrefix(prefixes));
};

export const removeCacheEntry = async (key: string): Promise<void> => {
  await getTable(getCacheTableName(key)).delete(key);
};

const LEGACY_LOCAL_AUDIO_CACHE_PREFIX = 'audio_local:';
const LEGACY_LOCAL_AUDIO_LEVEL_PREFIX = 'audioLevel_local:';

export interface LegacyLocalAudioCacheCleanupResult {
  skipped: boolean;
  removedAudioKeys: string[];
  removedLevelKeys: string[];
}

let legacyLocalAudioCleanupInFlight: Promise<LegacyLocalAudioCacheCleanupResult> | null = null;

/**
 * One-time cleanup for redundant `audio_local:` blobs and `audioLevel_local:` metadata entries
 * previously cached for Android SAF/external local tracks. Uses key-only prefix queries so Blob
 * payloads are never deserialized, and silently degrades on storage errors.
 */
export const cleanupLegacyLocalAudioCache = async (): Promise<LegacyLocalAudioCacheCleanupResult> => {
  if (legacyLocalAudioCleanupInFlight) {
    return legacyLocalAudioCleanupInFlight;
  }

  const task = (async (): Promise<LegacyLocalAudioCacheCleanupResult> => {
    try {
      const marker = await appDatabase.api_cache.get(LEGACY_LOCAL_AUDIO_CACHE_CLEANUP_MARKER_KEY);
      if (marker) {
        return { skipped: true, removedAudioKeys: [], removedLevelKeys: [] };
      }

      const [audioKeysRaw, levelKeysRaw] = await Promise.all([
        appDatabase.media_cache.where('key').startsWith(LEGACY_LOCAL_AUDIO_CACHE_PREFIX).primaryKeys(),
        appDatabase.metadata_cache.where('key').startsWith(LEGACY_LOCAL_AUDIO_LEVEL_PREFIX).primaryKeys(),
      ]);
      const removedAudioKeys = audioKeysRaw.map(String).filter(key => key.startsWith(LEGACY_LOCAL_AUDIO_CACHE_PREFIX));
      const removedLevelKeys = levelKeysRaw.map(String).filter(key => key.startsWith(LEGACY_LOCAL_AUDIO_LEVEL_PREFIX));

      await appDatabase.transaction(
        'rw',
        appDatabase.media_cache,
        appDatabase.metadata_cache,
        appDatabase.api_cache,
        async () => {
          if (removedAudioKeys.length > 0) {
            await appDatabase.media_cache.bulkDelete(removedAudioKeys);
          }
          if (removedLevelKeys.length > 0) {
            await appDatabase.metadata_cache.bulkDelete(removedLevelKeys);
          }
          const now = Date.now();
          await appDatabase.api_cache.put({
            key: LEGACY_LOCAL_AUDIO_CACHE_CLEANUP_MARKER_KEY,
            data: {
              cleanedAt: now,
              removedAudioCount: removedAudioKeys.length,
              removedLevelCount: removedLevelKeys.length,
            },
            timestamp: now,
          });
        },
      );

      if (removedAudioKeys.length > 0 || removedLevelKeys.length > 0) {
        console.log(
          `[Cache] Cleaned up legacy local audio cache entries (audio=${removedAudioKeys.length}, level=${removedLevelKeys.length})`,
        );
      }
      return { skipped: false, removedAudioKeys, removedLevelKeys };
    } catch (error) {
      console.warn('[Cache] Failed to clean up legacy local audio cache entries:', error);
      return { skipped: false, removedAudioKeys: [], removedLevelKeys: [] };
    }
  })();

  legacyLocalAudioCleanupInFlight = task;
  try {
    return await task;
  } finally {
    if (legacyLocalAudioCleanupInFlight === task) {
      legacyLocalAudioCleanupInFlight = null;
    }
  }
};

// The user's own playlists live in api_cache beside the caches (services/foliaPlaylist/foliaPlaylistRows.ts:
// `folia_playlists_meta`, `folia_playlist:<id>`; before them `local_playlists`, kept for going back a version).
// They are not a cache: clearing everything leaves them.
const isUserPlaylistKey = (key: string): boolean => key.startsWith('folia_playlist') || key === 'local_playlists';

export const clearCacheTables = async (preserveKeys: string[] = []): Promise<void> => {
  const preserved = new Set([
    ...preserveKeys,
    LOCAL_LIBRARY_BOOTSTRAP_MARKER_KEY,
    LOCAL_LIBRARY_ARTIST_SPLIT_MARKER_KEY,
    LEGACY_LOCAL_AUDIO_CACHE_CLEANUP_MARKER_KEY,
  ]);
  await appDatabase.transaction('rw', CACHE_TABLE_NAMES, async () => {
    await Promise.all(CACHE_TABLE_NAMES.map(async name => {
      const table = getTable(name);
      const keys = await table.toCollection().primaryKeys();
      const deletedKeys = keys.map(String).filter(key => !preserved.has(key) && !isUserPlaylistKey(key));
      await table.bulkDelete(deletedKeys);
    }));
  });
};

// The count reads every row back and measures it: on a used install tens of megabytes, which held
// the page in one task of 130-175 ms as the settings window opened (the window asks for it as it
// opens). A worker counts the same rows off the page. Where there is no worker, or it fails, or it
// does not see the database, they are counted here.
const countCacheUsageOffThread = (): Promise<CacheUsage> | null => {
  if (typeof Worker === 'undefined') return null;
  let worker: Worker;
  try {
    worker = new Worker(new URL('../../workers/cacheUsage.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
  return new Promise((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<{ usage?: CacheUsage; error?: string }>) => {
      worker.terminate();
      if (event.data.usage) resolve(event.data.usage);
      else reject(new Error(event.data.error));
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || 'worker error'));
    };
    worker.postMessage({ databaseName: appDatabase.name, tableNames: CACHE_TABLE_NAMES });
  });
};

export const getBrowserCacheUsageByCategory = async (): Promise<CacheUsage> => {
  const offThread = countCacheUsageOffThread();
  if (offThread) {
    try {
      return await offThread;
    } catch (error) {
      console.warn('[Cache] Counting the cache on the page instead:', error);
    }
  }
  const usage = emptyCacheUsage();
  const entries = (await Promise.all(CACHE_TABLE_NAMES.map(name => getTable(name).toArray()))).flat();
  entries.forEach(entry => countCacheEntry(usage, entry));
  return usage;
};

export const clearBrowserCacheByCategory = async (category: CacheCategory): Promise<void> => {
  await appDatabase.transaction('rw', CACHE_TABLE_NAMES, async () => {
    await Promise.all(CACHE_TABLE_NAMES.map(async name => {
      const table = getTable(name);
      const keys = (await table.toCollection().primaryKeys()).map(String).filter(key => matchesCategory(key, category));
      await table.bulkDelete(keys);
    }));
  });
};
