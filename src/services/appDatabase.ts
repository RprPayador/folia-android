import Dexie, { type Table } from 'dexie';
import type { LocalSong } from '../types';
import type { LocalLibraryAssignment, LocalLibraryEntity } from '../types/localLibrary';
import type { LocalCoverAsset } from '../types/localCover';
import { migrateLegacyLocalSongRecords } from './localLibraryV8Migration';
import { getLocalSongAlbumContextKey } from '../utils/localLibraryNames';
import { getDuplicateImportSongKey } from './foliaPlaylist/localSongDuplicates';

// src/services/appDatabase.ts
// Owns the complete typed Dexie schema for local songs, entities, and content-addressed cover assets.

export const APP_DATABASE_NAME = 'KineticPlayerDB';
export const APP_DATABASE_VERSION_CHANGE_EVENT = 'folia-database-version-change';
export const LOCAL_LIBRARY_BOOTSTRAP_MARKER_KEY = 'local_library_entities_bootstrap_v1';
export const LOCAL_LIBRARY_ARTIST_SPLIT_MARKER_KEY = 'local_library_artist_delimiter_split_v1';
export const LEGACY_LOCAL_AUDIO_CACHE_CLEANUP_MARKER_KEY = 'legacy_local_audio_cache_cleanup_v1';

export interface StoredCacheEntry<T = unknown> {
  key: string;
  data: T;
  timestamp: number;
  size?: number;
  lastAccessedAt?: number;
}

export interface ThemeRegistryRecord {
  fingerprint: string;
  [key: string]: unknown;
}

export class AppDatabase extends Dexie {
  session!: Table<unknown, string>;
  api_cache!: Table<StoredCacheEntry, string>;
  user_cache!: Table<StoredCacheEntry, string>;
  media_cache!: Table<StoredCacheEntry, string>;
  metadata_cache!: Table<StoredCacheEntry, string>;
  local_music!: Table<LocalSong, string>;
  theme_registry!: Table<ThemeRegistryRecord, string>;
  local_library_entities!: Table<LocalLibraryEntity, string>;
  local_library_assignments!: Table<LocalLibraryAssignment, string>;
  local_cover_assets!: Table<LocalCoverAsset, string>;

  constructor(name = APP_DATABASE_NAME) {
    super(name);

    this.version(0.6).stores({
      session: '',
      api_cache: 'key',
      user_cache: 'key',
      media_cache: 'key',
      metadata_cache: 'key',
      local_music: 'id',
      theme_registry: 'fingerprint',
    });

    this.version(0.7).stores({
      session: '',
      api_cache: 'key',
      user_cache: 'key',
      media_cache: 'key',
      metadata_cache: 'key',
      local_music: 'id',
      theme_registry: 'fingerprint',
      local_library_entities: 'id, kind, *normalizedAliases, mergedInto, needsReview, createdAt',
      local_library_assignments: 'songId, *artistEntityIds, albumEntityId, artistOrigin, albumOrigin',
    });

    this.version(0.8).stores({
      session: '',
      api_cache: 'key',
      user_cache: 'key',
      media_cache: 'key',
      metadata_cache: 'key',
      local_music: 'id',
      theme_registry: 'fingerprint',
      local_library_entities: 'id, kind, *normalizedAliases, mergedInto, needsReview, createdAt',
      local_library_assignments: 'songId, *artistEntityIds, albumEntityId, artistOrigin, albumOrigin',
    }).upgrade(async transaction => {
      const legacySongs = await transaction.table<LocalSong, string>('local_music').toArray();
      const migrated = migrateLegacyLocalSongRecords(legacySongs as Array<LocalSong & Record<string, unknown>>);
      await Promise.all([
        transaction.table('local_music').bulkPut(migrated.songs),
        transaction.table('local_library_entities').clear().then(() => (
          transaction.table('local_library_entities').bulkPut(migrated.entities)
        )),
        transaction.table('local_library_assignments').clear().then(() => (
          transaction.table('local_library_assignments').bulkPut(migrated.assignments)
        )),
      ]);
    });

    this.version(0.9).stores({
      session: '',
      api_cache: 'key',
      user_cache: 'key',
      media_cache: 'key',
      metadata_cache: 'key',
      local_music: 'id, localCoverAssetId',
      theme_registry: 'fingerprint',
      local_library_entities: 'id, kind, *normalizedAliases, mergedInto, needsReview, createdAt',
      local_library_assignments: 'songId, *artistEntityIds, albumEntityId, artistOrigin, albumOrigin',
      local_cover_assets: 'id',
    });

    // albumContextKey: the import-time folder + album key, so assigning an imported batch finds same-folder
    // albums by index instead of reading every song. Existing records get it once here; writes keep it current.
    this.version(1).stores({
      session: '',
      api_cache: 'key',
      user_cache: 'key',
      media_cache: 'key',
      metadata_cache: 'key',
      local_music: 'id, localCoverAssetId, albumContextKey',
      theme_registry: 'fingerprint',
      local_library_entities: 'id, kind, *normalizedAliases, mergedInto, needsReview, createdAt',
      local_library_assignments: 'songId, *artistEntityIds, albumEntityId, artistOrigin, albumOrigin',
      local_cover_assets: 'id',
    }).upgrade(transaction => transaction.table<LocalSong, string>('local_music').toCollection().modify(song => {
      // A malformed record must not fail the upgrade (the database would not open); it simply gets no key
      // and is still grouped by its album name, only without the same-folder hint.
      let albumContextKey: string | undefined;
      try {
        albumContextKey = getLocalSongAlbumContextKey(song);
      } catch {
        albumContextKey = undefined;
      }
      if (albumContextKey) song.albumContextKey = albumContextKey;
      else delete song.albumContextKey;
    }));

    // duplicateImportKey: the normalized duplicate-import group key, so playlist favorite/add/repair paths
    // resolve canonical local songs by index instead of scanning the entire local_music table.
    const computeDuplicateImportKey = (song: LocalSong): string | null => {
      try {
        return getDuplicateImportSongKey(song);
      } catch {
        return null;
      }
    };

    const syncDuplicateImportKey = (song: LocalSong): void => {
      const duplicateImportKey = computeDuplicateImportKey(song);
      if (duplicateImportKey) song.duplicateImportKey = duplicateImportKey;
      else delete song.duplicateImportKey;
    };

    this.version(2).stores({
      session: '',
      api_cache: 'key',
      user_cache: 'key',
      media_cache: 'key',
      metadata_cache: 'key',
      local_music: 'id, localCoverAssetId, albumContextKey, duplicateImportKey',
      theme_registry: 'fingerprint',
      local_library_entities: 'id, kind, *normalizedAliases, mergedInto, needsReview, createdAt',
      local_library_assignments: 'songId, *artistEntityIds, albumEntityId, artistOrigin, albumOrigin',
      local_cover_assets: 'id',
    }).upgrade(transaction => transaction.table<LocalSong, string>('local_music').toCollection().modify(song => {
      syncDuplicateImportKey(song);
    }));

    // media_cache LRU metadata: index lastAccessedAt and timestamp so Android/WebView audio quota
    // pruning can track byte size and recency without loading every audio Blob into memory at once.
    this.version(3).stores({
      session: '',
      api_cache: 'key',
      user_cache: 'key',
      media_cache: 'key, lastAccessedAt, timestamp',
      metadata_cache: 'key',
      local_music: 'id, localCoverAssetId, albumContextKey, duplicateImportKey',
      theme_registry: 'fingerprint',
      local_library_entities: 'id, kind, *normalizedAliases, mergedInto, needsReview, createdAt',
      local_library_assignments: 'songId, *artistEntityIds, albumEntityId, artistOrigin, albumOrigin',
      local_cover_assets: 'id',
    }).upgrade(transaction => (
      transaction.table<StoredCacheEntry, string>('media_cache')
        .where('key')
        .startsWith('audio_')
        .modify(entry => {
          const fallbackTimestamp = Number.isFinite(entry.timestamp) ? entry.timestamp : 0;
          if (typeof entry.lastAccessedAt !== 'number' || !Number.isFinite(entry.lastAccessedAt)) {
            entry.lastAccessedAt = fallbackTimestamp;
          }
          if (typeof entry.size !== 'number' || !Number.isFinite(entry.size) || entry.size < 0) {
            entry.size = typeof Blob !== 'undefined' && entry.data instanceof Blob ? entry.data.size : 0;
          }
        })
    ));

    this.local_music.hook('creating', (_primKey, obj) => {
      syncDuplicateImportKey(obj);
    });

    this.local_music.hook('updating', (modifications, _primKey, obj) => {
      const merged = { ...obj, ...modifications } as LocalSong;
      const nextKey = computeDuplicateImportKey(merged);
      if (nextKey) {
        return obj.duplicateImportKey === nextKey ? undefined : { duplicateImportKey: nextKey };
      }
      return obj.duplicateImportKey === undefined ? undefined : { duplicateImportKey: undefined };
    });

    this.on('versionchange', event => {
      this.close();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(APP_DATABASE_VERSION_CHANGE_EVENT, {
          detail: { oldVersion: event.oldVersion, newVersion: event.newVersion },
        }));
        window.setTimeout(() => window.location.reload(), 0);
      }
    });
  }
}

export const appDatabase = new AppDatabase();
