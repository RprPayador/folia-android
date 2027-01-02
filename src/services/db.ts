import { getElectronBridgeWithMethods, getElectronMethod } from '../platform/runtime';
import type { LocalLibrarySnapshot, LocalSong } from '../types';
import type { MigrationResult } from '../utils/lyrics/renderHints';
import { appDatabase } from './appDatabase';
import type { CacheData, SessionData } from './dbTypes';
import {
  assignImportedSongs,
  deleteSongAssignment,
  deleteSongAssignments,
  ensureLocalLibraryInitialized,
} from './localLibraryCatalogService';
import {
  clearBrowserCacheByCategory,
  clearCacheTables,
  getBrowserCacheUsageByCategory,
  getCacheKeysByPrefix,
  hasCacheEntry,
  putCacheEntries,
  putCacheEntry,
  readCacheEntriesByKey,
  readCacheEntriesByKeys,
  readCacheEntriesByPrefix,
  readCacheEntry,
  readCacheKeysByPrefix as readCacheKeysByPrefixFromRepository,
  removeCacheEntries,
  removeCacheEntriesByPrefix,
  removeCacheEntry,
  type CacheCategory,
  type CacheEntryRecord,
  type CacheTableName,
  type CacheWriteEntry,
} from './repositories/cacheRepository';
import {
  readLocalSong,
  readLocalSongs,
  readLocalSongsByIds,
} from './repositories/localSongRepository';
import { clearSessionValues, putSessionValue, readSession } from './repositories/sessionRepository';
import {
  clearThemeRegistryEntries,
  readThemeRegistryEntries,
  readThemeRegistryEntriesByFingerprints,
  readThemeRegistryEntry,
  replaceThemeRegistryEntries,
  writeThemeRegistryEntries,
} from './repositories/themeRegistryRepository';
import { clearCoverAssets, getCoverAssetUsage } from './binaryAssetStore';
import { clearLocalCoverBinaries } from './localCoverBinaryStore';
import { resetFoliaPlaylistStorage } from './foliaPlaylist/foliaPlaylistStorage';
import {
  cancelLocalCoverAssetMigration,
  resetLocalCoverAssetRuntime,
} from './localCoverAssetService';

// src/services/db.ts
// Keeps the historical storage API stable while delegating every IndexedDB operation to Dexie repositories.

export type { CacheData, SessionData } from './dbTypes';
export { getCacheKeysByPrefix, removeCacheEntries, removeCacheEntriesByPrefix };

const getElectronAudioCacheBridge = () => getElectronBridgeWithMethods(
  'getAudioCacheUsage',
  'clearAudioCache',
);

const getElectronAudioCacheStats = () => getElectronMethod('getAudioCacheStats');

export type CacheReadResult<T> =
    | { ok: true; value: T | null }
    | { ok: false; error: unknown };

export type CacheWriteResult =
    | { ok: true }
    | { ok: false; error: unknown };

export type SessionDataReadResult =
    | { ok: true; value: SessionData }
    | { ok: false; error: unknown };

export const saveSessionDataResult = async (
    key: keyof SessionData,
    value: unknown,
): Promise<CacheWriteResult> => {
    try {
        await putSessionValue(key, value);
        return { ok: true };
    } catch (error) {
        console.error(`[DB] Failed to save session key "${key}"`, error);
        return { ok: false, error };
    }
};

export const saveSessionData = async (key: keyof SessionData, value: unknown): Promise<void> => {
    await saveSessionDataResult(key, value);
};

export const getSessionDataResult = async (): Promise<SessionDataReadResult> => {
    try {
        return { ok: true, value: await readSession() };
    } catch (error) {
        console.error('[DB] Failed to read session data', error);
        return { ok: false, error };
    }
};

export const getSessionData = async (): Promise<SessionData> => {
    const result = await getSessionDataResult();
    return result.ok ? result.value : {};
};

export const clearSession = async (): Promise<void> => {
  try {
    await clearSessionValues();
  } catch (error) {
    console.error('Failed to clear DB', error);
  }
};

export const saveToCacheResult = async (
    key: string,
    data: unknown,
): Promise<CacheWriteResult> => {
    try {
        await putCacheEntry(key, data);
        return { ok: true };
    } catch (error) {
        console.error(`[DB] Cache save failed for key "${key}"`, error);
        return { ok: false, error };
    }
};

export const saveToCache = async (key: string, data: unknown): Promise<void> => {
    await saveToCacheResult(key, data);
};

export const getFromCacheResult = async <T = unknown>(key: string): Promise<CacheReadResult<T>> => {
    try {
        return { ok: true, value: await readCacheEntry<T>(key) };
    } catch (error) {
        console.error(`[DB] Cache read failed for key "${key}"`, error);
        return { ok: false, error };
    }
};

export const saveManyToCache = async (entries: ReadonlyArray<CacheWriteEntry>): Promise<void> => {
  try {
    await putCacheEntries(entries);
  } catch (error) {
    console.error('[DB] Cache batch save failed', error);
  }
};

export const getFromCache = async <T>(key: string): Promise<T | null> => {
    const result = await getFromCacheResult<T>(key);
    return result.ok ? result.value : null;
};

export const getManyFromCache = async <T>(
  keys: readonly string[],
): Promise<Map<string, CacheEntryRecord<T>>> => {
  try {
    return await readCacheEntriesByKeys<T>(keys);
  } catch (error) {
    console.error('[DB] Cache batch read failed', error);
    return new Map();
  }
};

export const readCacheKeysByPrefix = async (
  prefix: string,
  tableNames?: CacheTableName[],
): Promise<string[]> => {
  try {
    return await readCacheKeysByPrefixFromRepository(prefix, tableNames);
  } catch (error) {
    console.error('[DB] Cache key prefix scan failed', error);
    return [];
  }
};

export const hasInCache = async (key: string): Promise<boolean> => {
    try {
        return await hasCacheEntry(key);
    } catch (error) {
        console.error(`[DB] Cache existence check failed for key "${key}"`, error);
        return false;
    }
};

export const getCacheEntriesByPrefix = async <T>(
  prefix: string,
  tableNames?: CacheTableName[],
): Promise<Array<{ key: string; data: T; timestamp: number }>> => {
  try {
    return await readCacheEntriesByPrefix<T>(prefix, tableNames);
  } catch (error) {
    console.error('Cache prefix scan failed', error);
    return [];
  }
};

export const getCacheEntriesByKey = async <T>(
  predicate: (key: string) => boolean,
  tableNames?: CacheTableName[],
): Promise<Array<{ key: string; data: T; timestamp: number }>> => {
  try {
    return await readCacheEntriesByKey<T>(predicate, tableNames);
  } catch (error) {
    console.error('Cache key scan failed', error);
    return [];
  }
};

export const getFromCacheWithMigration = async <T>(
  key: string,
  migrate: (data: T) => MigrationResult<T>,
): Promise<T | null> => {
  const cached = await getFromCache<T>(key);
  if (!cached) return null;
  const migration = migrate(cached);
  if (migration.changed) {
    void saveToCache(key, migration.value).catch(error => {
      console.warn(`[DB] Failed to write back migrated cache entry: ${key}`, error);
    });
  }
  return migration.value;
};

export const removeFromCacheResult = async (key: string): Promise<CacheWriteResult> => {
    try {
        await removeCacheEntry(key);
        return { ok: true };
    } catch (error) {
        console.error(`[DB] Cache remove failed for key "${key}"`, error);
        return { ok: false, error };
    }
};

export const removeFromCache = async (key: string): Promise<void> => {
    await removeFromCacheResult(key);
};

export const getThemeRegistryEntries = readThemeRegistryEntries;
export const getThemeRegistryEntry = readThemeRegistryEntry;
export const getThemeRegistryEntriesByFingerprints = readThemeRegistryEntriesByFingerprints;
export const upsertThemeRegistryEntries = writeThemeRegistryEntries;
export const clearThemeRegistry = clearThemeRegistryEntries;
export const replaceThemeRegistry = replaceThemeRegistryEntries;

export const clearCache = async (preserveKeys: string[] = []): Promise<void> => {
  try {
    await clearCacheTables(preserveKeys);
    const electronBridge = getElectronAudioCacheBridge();
    if (electronBridge && !preserveKeys.some(key => key.startsWith('audio_'))) {
      await electronBridge.clearAudioCache();
    }
    if (!preserveKeys.some(key => key.startsWith('cover_'))) await clearCoverAssets();
  } catch (error) {
    console.error('Clear cache failed', error);
  }
};

export const getCacheUsageByCategory = async (): Promise<{
  playlist: number;
  lyrics: number;
  cover: number;
  media: number;
  analysis: number;
  volumeBalance: number;
  mediaCount: number;
}> => {
  try {
    const usage = await getBrowserCacheUsageByCategory();
    const getAudioCacheStats = getElectronAudioCacheStats();
    const electronBridge = getElectronAudioCacheBridge();
    if (getAudioCacheStats) {
      const stats = await getAudioCacheStats();
      usage.media += stats.size;
      usage.mediaCount += stats.count;
    } else if (electronBridge) {
      usage.media += await electronBridge.getAudioCacheUsage();
    }
    usage.cover += await getCoverAssetUsage();
    return usage;
  } catch {
    return { playlist: 0, lyrics: 0, cover: 0, media: 0, analysis: 0, volumeBalance: 0, mediaCount: 0 };
  }
};

export const clearCacheByCategory = async (category: CacheCategory): Promise<void> => {
  try {
    await clearBrowserCacheByCategory(category);
    const electronBridge = getElectronAudioCacheBridge();
    if (category === 'media' && electronBridge) {
      await electronBridge.clearAudioCache();
    }
    if (category === 'cover') await clearCoverAssets();
  } catch (error) {
    console.error('Failed to clear cache by category', error);
  }
};

export const saveLocalSong = async (song: LocalSong): Promise<void> => {
  await ensureLocalLibraryInitialized();
  await assignImportedSongs([song]);
};

export const saveLocalSongs = async (songs: LocalSong[]): Promise<void> => {
  await ensureLocalLibraryInitialized();
  await assignImportedSongs(songs);
};

export type LocalSongsReadResult =
  | { ok: true; songs: LocalSong[] }
  | { ok: false; error: unknown };

export type LocalSongReadResult =
  | { ok: true; song: LocalSong | undefined }
  | { ok: false; error: unknown };

export const getLocalSongs = async (): Promise<LocalSong[]> => {
  try {
    await ensureLocalLibraryInitialized();
    return await readLocalSongs();
  } catch (error) {
    console.error('[DB] Failed to get local songs', error);
    throw error;
  }
};

export const getLocalSongsResult = async (): Promise<LocalSongsReadResult> => {
  try {
    return { ok: true, songs: await getLocalSongs() };
  } catch (error) {
    return { ok: false, error };
  }
};

/**
 * 按 id 读一首本地歌曲的最新记录，并显式区分「记录不存在」与「读取失败」。
 * 不走 ensureLocalLibraryInitialized，供恢复播放、系统媒体点播与单曲歌词导出等热路径直接按主键查询。
 */
export const getLocalSongResult = async (id: string): Promise<LocalSongReadResult> => {
  try {
    return { ok: true, song: await readLocalSong(id) };
  } catch (error) {
    console.error('[DB] Failed to get local song', error);
    return { ok: false, error };
  }
};

/**
 * 按 id 读一首本地歌曲的最新记录。
 * 不走 ensureLocalLibraryInitialized：那一步要把 local_music 和 assignments 的主键整表读一遍，
 * 而这里只服务切歌、匹配写回这类「只关心一首」的热路径。读失败或记录不存在时返回 undefined。
 */
export const getLocalSong = async (id: string): Promise<LocalSong | undefined> => {
  try {
    return await readLocalSong(id);
  } catch (error) {
    console.error('Failed to get local song', error);
    return undefined;
  }
};

/**
 * 按主键集合分批读取本地歌曲的最新记录。
 * 不走 ensureLocalLibraryInitialized：与 getLocalSong 一致，用于扫描收尾、批量删除等只关心目标主键集合的热路径，
 * 避免对 local_music 和 assignments 执行全表扫描。
 */
export const getLocalSongsByIds = async (ids: readonly string[]): Promise<LocalSong[]> => {
  if (ids.length === 0) return [];
  try {
    return await readLocalSongsByIds(ids);
  } catch (error) {
    console.error('[DB] Failed to get local songs by ids', error);
    throw error;
  }
};

export const deleteLocalSong = async (id: string): Promise<void> => {
  try {
    await deleteSongAssignment(id);
  } catch (error) {
    console.error('Failed to delete local song', error);
  }
};

export const deleteLocalSongs = async (ids: string[]): Promise<void> => {
  try {
    await deleteSongAssignments(ids);
  } catch (error) {
    console.error('Failed to delete local songs', error);
  }
};

export const clearAllData = async (): Promise<void> => {
  try {
    const electronBridge = getElectronAudioCacheBridge();
    if (electronBridge) await electronBridge.clearAudioCache();
    await clearCoverAssets();
    await cancelLocalCoverAssetMigration();
    await clearLocalCoverBinaries();
    resetLocalCoverAssetRuntime();
    await appDatabase.delete();
    await appDatabase.open();
    // Folia 歌单在它自己的库里（FoliaPlaylistsDB），一起清掉。
    await resetFoliaPlaylistStorage();
    // 歌曲评论（FoliaSongNotesDB）不清：用户定的长期保留（2026-11-24），确认框的文案写明了。
  } catch (error) {
    console.error('Failed to clear all data', error);
  }
};

/**
 * Writes every imported root's directory handle as one row, and returns the roots that row now holds.
 *
 * One handle IndexedDB can no longer serialize fails the whole row ("DataError Failed to write blobs"),
 * and every later import rewrote that same bad handle with the new one, so no new root was ever kept
 * and its songs could not be found again after a restart. When the row fails, each handle is tried
 * alone in a probe row (twice, so one passing failure is not taken for a broken handle), and the
 * real row is written once with the ones that stored: a broken old root costs only itself, and
 * readers never see the row part-way through.
 *
 * When no handle stores at all the trouble is the database rather than a handle: the row on disk is
 * left as it was (it still reads), and null is returned - as it is whenever the row was not rewritten.
 */
export const saveDirHandles = async (handles: Record<string, FileSystemDirectoryHandle>): Promise<string[] | null> => {
  try {
    await putCacheEntry(LOCAL_DIR_HANDLES_KEY, handles);
    return Object.keys(handles);
  } catch (error) {
    console.warn('[LocalMusic] Saving the directory handles failed; trying them one at a time', error);
  }
  const kept: Record<string, FileSystemDirectoryHandle> = {};
  const dropped: string[] = [];
  for (const [root, handle] of Object.entries(handles)) {
    if (await storesAlone(root, handle)) kept[root] = handle;
    else dropped.push(root);
  }
  // No handle stored: either every one is broken, or the database is failing. A row without
  // handles tells them apart - it stores only when the database is fine.
  const databaseWrites = Object.keys(kept).length > 0 || await probeWrites();
  try {
    await removeCacheEntry(LOCAL_DIR_HANDLES_PROBE_KEY);
  } catch (error) {
    console.warn('[LocalMusic] Removing the directory handle probe row failed', error);
  }
  if (!databaseWrites) {
    console.error('[LocalMusic] No directory handle could be stored; the saved ones are left as they were');
    return null;
  }
  try {
    await putCacheEntry(LOCAL_DIR_HANDLES_KEY, kept);
  } catch (error) {
    console.error('[LocalMusic] Saving the directory handles that stored alone failed', error);
    return null;
  }
  if (dropped.length > 0) console.warn(`[LocalMusic] Dropped ${dropped.length} directory handle(s) that can no longer be stored: ${dropped.join(', ')}`);
  return Object.keys(kept);
};

const LOCAL_DIR_HANDLES_KEY = 'local_dir_handles';
// Scratch row for saveDirHandles' one-at-a-time tries, removed right after; never read.
const LOCAL_DIR_HANDLES_PROBE_KEY = 'local_dir_handles_probe';

// Whether the probe row takes a write that holds no handle at all.
const probeWrites = async (): Promise<boolean> => {
  try {
    await putCacheEntry(LOCAL_DIR_HANDLES_PROBE_KEY, {});
    return true;
  } catch (error) {
    console.error('[LocalMusic] The directory handle row cannot be written at all', error);
    return false;
  }
};

// Whether one root's handle can be written on its own, tried twice before it counts as broken.
const storesAlone = async (root: string, handle: FileSystemDirectoryHandle): Promise<boolean> => {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await putCacheEntry(LOCAL_DIR_HANDLES_PROBE_KEY, { [root]: handle });
      return true;
    } catch (error) {
      lastError = error;
    }
  }
  console.warn(`[LocalMusic] Directory handle for "${root}" cannot be stored any more`, lastError);
  return false;
};

export const getDirHandles = async (): Promise<Record<string, FileSystemDirectoryHandle>> => (
  (await getFromCache<Record<string, FileSystemDirectoryHandle>>('local_dir_handles')) || {}
);

/** Removes one root's directory handle; true when the saved row no longer holds it. */
export const deleteDirHandle = async (rootFolderName: string): Promise<boolean> => {
  const handles = await getDirHandles();
  if (!(rootFolderName in handles)) return true;
  delete handles[rootFolderName];
  // null: the row was not rewritten and still holds this root.
  return (await saveDirHandles(handles)) !== null;
};

/** Removes multiple roots' directory handles in one write; true when the saved row no longer holds them. */
export const deleteDirHandles = async (rootFolderNames: Iterable<string>): Promise<boolean> => {
  const targetSet = new Set(Array.from(rootFolderNames).filter(Boolean));
  if (targetSet.size === 0) return true;
  const handles = await getDirHandles();
  const entries = Object.entries(handles);
  const remainingEntries = entries.filter(([rootFolderName]) => !targetSet.has(rootFolderName));
  if (remainingEntries.length === entries.length) return true;
  return (await saveDirHandles(Object.fromEntries(remainingEntries))) !== null;
};

const getLocalSnapshotCacheKey = (rootFolderName: string) => `local_snapshot_${rootFolderName}`;

export const saveLocalLibrarySnapshot = async (snapshot: LocalLibrarySnapshot): Promise<void> => {
  await saveToCache(getLocalSnapshotCacheKey(snapshot.rootFolderName), snapshot);
};

export const getLocalLibrarySnapshot = async (rootFolderName: string): Promise<LocalLibrarySnapshot | null> => (
  await getFromCache<LocalLibrarySnapshot>(getLocalSnapshotCacheKey(rootFolderName))
);

export const deleteLocalLibrarySnapshot = async (rootFolderName: string): Promise<void> => {
  await removeFromCache(getLocalSnapshotCacheKey(rootFolderName));
};

export const deleteLocalLibrarySnapshots = async (rootFolderNames: Iterable<string>): Promise<void> => {
  const keys = Array.from(new Set(rootFolderNames)).filter(Boolean).map(getLocalSnapshotCacheKey);
  if (keys.length === 0) return;
  try {
    await removeCacheEntries(keys);
  } catch (error) {
    console.error('[DB] Failed to delete local library snapshots', error);
  }
};
