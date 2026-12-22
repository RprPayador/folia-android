import type { LocalSong } from '../types';
import type {
  LocalLibraryAssignment,
  LocalLibraryAssignmentOrigin,
  LocalLibraryEntity,
  LocalSongMetadataSource,
} from '../types/localLibrary';
import { followEntityRedirect, type LocalLibraryIndex } from '../utils/localLibraryIndex';
import {
  cleanLocalLibraryName,
  getImportedAlbumName,
  getImportedArtistNames,
  normalizeLocalLibraryName,
  splitLocalLibraryArtistNames,
} from '../utils/localLibraryNames';
import { appDatabase } from './appDatabase';
import { createLocalLibraryAssignment, resolveEntityNames } from './localLibraryCatalogInternals';
import { assignImportedSongs } from './localLibraryImportCatalog';
import { sanitizeLocalSongForStorage } from './repositories/localSongRepository';
import { deleteUnreferencedLocalCoverAssets } from './localCoverAssetService';

// src/services/localLibraryCatalogService.ts
// Applies every song/entity/assignment mutation in a single Dexie transaction.

export { assignImportedSongs, ensureLocalLibraryInitialized } from './localLibraryImportCatalog';
export {
  mergeEntities,
  moveEntityMembersToExistingEntity,
  setEntityDisplayName,
  splitArtistEntityToTargets,
  splitEntity,
} from './localLibraryEntityMutations';

const byPrimaryKey = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

const collectNormalizedNames = (names: string[]): string[] => {
  const normalized = new Set<string>();
  names.forEach(name => {
    const cleaned = cleanLocalLibraryName(name);
    if (cleaned) normalized.add(normalizeLocalLibraryName(cleaned));
  });
  return Array.from(normalized);
};

const emptyEntityIndex = (): LocalLibraryIndex => ({
  entitiesById: new Map(),
  entityIdsByAlias: new Map(),
  assignmentsBySongId: new Map(),
});

// Must be called with non-empty normalizedNames inside a Dexie transaction so it always issues a Dexie request.
const prefetchEntityIndexForNames = async (
  normalizedNames: string[],
  preferredIds: string[],
): Promise<LocalLibraryIndex> => {
  const normalizedSet = new Set(normalizedNames);
  const entitiesById = new Map<string, LocalLibraryEntity>();
  const aliasRows = await appDatabase.local_library_entities
    .where('normalizedAliases')
    .anyOf(normalizedNames)
    .toArray();
  aliasRows.forEach(entity => entitiesById.set(entity.id, entity));

  const aliasEntities = Array.from(entitiesById.values()).sort((left, right) => byPrimaryKey(left.id, right.id));
  const entityIdsByAlias = new Map<string, string[]>();
  aliasEntities.forEach(entity => {
    entity.normalizedAliases.forEach(alias => {
      if (!normalizedSet.has(alias)) return;
      const key = `${entity.kind}:${alias}`;
      const existing = entityIdsByAlias.get(key);
      if (existing) existing.push(entity.id);
      else entityIdsByAlias.set(key, [entity.id]);
    });
  });

  const missingIds = new Set<string>();
  const pendingOf = (ids: Iterable<string>) =>
    Array.from(new Set(ids)).filter(id => Boolean(id) && !entitiesById.has(id) && !missingIds.has(id));

  let pending = pendingOf([
    ...aliasEntities.flatMap(entity => (entity.mergedInto ? [entity.mergedInto] : [])),
    ...preferredIds,
  ]);
  while (pending.length > 0) {
    const requested = pending;
    const rows = await appDatabase.local_library_entities.bulkGet(requested);
    const nextMerged: string[] = [];
    requested.forEach((id, position) => {
      const entity = rows[position];
      if (entity) {
        entitiesById.set(id, entity);
        if (entity.mergedInto) nextMerged.push(entity.mergedInto);
      } else {
        missingIds.add(id);
      }
    });
    pending = pendingOf(nextMerged);
  }

  return {
    entitiesById,
    entityIdsByAlias,
    assignmentsBySongId: new Map(),
  };
};

export interface MatchedLocalMetadata {
  source?: LocalSongMetadataSource;
  title?: string;
  artists?: Array<{ id?: number | string; name: string }>;
  album?: { id?: number | string; name: string };
  songId?: number | string;
  coverUrl?: string;
}

export const applyMatchedMetadata = async (
  songId: string,
  metadata: MatchedLocalMetadata,
  options: {
    lyricsOnly?: boolean;
    songPatch?: Partial<LocalSong>;
    protectOrigins?: LocalLibraryAssignmentOrigin[];
    assignmentOrigin?: Extract<LocalLibraryAssignmentOrigin, 'auto-match' | 'manual-match'>;
    /** 自动匹配写回用：库里这首已被用户标记为纯音乐（匹配途中刚标上的也算）时整次不写，原样返回。 */
    skipIfMarkedPureMusic?: boolean;
  } = {},
): Promise<LocalSong | undefined> => {
  return await appDatabase.transaction(
    'rw',
    [appDatabase.local_music, appDatabase.local_library_entities, appDatabase.local_library_assignments],
    async () => {
      const song = await appDatabase.local_music.get(songId);
      if (!song) return undefined;
      if (options.skipIfMarkedPureMusic && song.markedPureMusic) return song;
      const updatedSong: LocalSong = { ...song, ...options.songPatch };
      const assignmentOrigin = options.assignmentOrigin || 'auto-match';
      if (metadata.source) {
        updatedSong.onlineMetadata = {
          source: metadata.source,
          songId: metadata.songId,
          albumId: metadata.album?.id,
          title: cleanLocalLibraryName(metadata.title),
          artists: metadata.artists?.filter(artist => cleanLocalLibraryName(artist.name)) || [],
          album: cleanLocalLibraryName(metadata.album?.name)
            ? { id: metadata.album?.id, name: cleanLocalLibraryName(metadata.album?.name)! }
            : undefined,
          coverUrl: metadata.coverUrl,
          matchMode: assignmentOrigin === 'manual-match' ? 'manual' : 'auto',
          matchedAt: Date.now(),
        };
      }
      if (!options.lyricsOnly) {
        const current = await appDatabase.local_library_assignments.get(songId);
        const protectedOrigins = new Set(options.protectOrigins || []);
        const hasArtistMetadata = metadata.artists !== undefined
          && !Boolean(current && protectedOrigins.has(current.artistOrigin));
        const artists = metadata.artists?.filter(artist => cleanLocalLibraryName(artist.name)) || [];
        const hasAlbumMetadata = Boolean(cleanLocalLibraryName(metadata.album?.name))
          && !Boolean(current && protectedOrigins.has(current.albumOrigin));
        const albumName = hasAlbumMetadata ? cleanLocalLibraryName(metadata.album?.name) : undefined;
        const normalizedNames = collectNormalizedNames([
          ...(hasArtistMetadata ? artists.map(artist => artist.name) : []),
          ...(albumName ? [albumName] : []),
        ]);
        const preferredIds = [
          ...(hasArtistMetadata && current?.artistEntityIds ? current.artistEntityIds : []),
          ...(albumName && current?.albumEntityId ? [current.albumEntityId] : []),
        ];
        const entityIndex = normalizedNames.length > 0
          ? await prefetchEntityIndexForNames(normalizedNames, preferredIds)
          : emptyEntityIndex();
        const createdEntities: LocalLibraryEntity[] = [];
        const artistIds = hasArtistMetadata
          ? resolveEntityNames(createdEntities, 'artist', artists.map(artist => artist.name), current?.artistEntityIds, entityIndex)
          : current?.artistEntityIds || [];
        const albumId = albumName
          ? resolveEntityNames(createdEntities, 'album', [albumName], current?.albumEntityId ? [current.albumEntityId] : [], entityIndex)[0]
          : current?.albumEntityId;
        if (metadata.title?.trim()) {
          updatedSong.title = metadata.title.trim();
          updatedSong.titleOrigin = assignmentOrigin;
        }
        await Promise.all([
          ...(createdEntities.length > 0 ? [appDatabase.local_library_entities.bulkPut(createdEntities)] : []),
          appDatabase.local_library_assignments.put({
            songId,
            artistEntityIds: artistIds,
            artistOrigin: hasArtistMetadata ? assignmentOrigin : current?.artistOrigin || 'import',
            albumEntityId: albumId,
            albumOrigin: hasAlbumMetadata ? assignmentOrigin : current?.albumOrigin || 'import',
            updatedAt: Date.now(),
          }),
        ]);
      }
      await appDatabase.local_music.put(sanitizeLocalSongForStorage(updatedSong));
      return updatedSong;
    },
  );
};

export const applyManualMetadata = async (
  songId: string,
  artistNames: string[],
  albumName?: string,
): Promise<LocalSong | undefined> => {
  return await appDatabase.transaction(
    'rw',
    [appDatabase.local_music, appDatabase.local_library_entities, appDatabase.local_library_assignments],
    async () => {
      const song = await appDatabase.local_music.get(songId);
      if (!song) return undefined;
      const current = await appDatabase.local_library_assignments.get(songId);
      const cleanedArtists = artistNames.flatMap(splitLocalLibraryArtistNames);
      const cleanedAlbum = cleanLocalLibraryName(albumName);
      const normalizedNames = collectNormalizedNames([
        ...cleanedArtists,
        ...(cleanedAlbum ? [cleanedAlbum] : []),
      ]);
      const preferredIds = [
        ...(current?.artistEntityIds || []),
        ...(cleanedAlbum && current?.albumEntityId ? [current.albumEntityId] : []),
      ];
      const entityIndex = normalizedNames.length > 0
        ? await prefetchEntityIndexForNames(normalizedNames, preferredIds)
        : emptyEntityIndex();
      const createdEntities: LocalLibraryEntity[] = [];
      const artistIds = resolveEntityNames(createdEntities, 'artist', cleanedArtists, current?.artistEntityIds, entityIndex);
      const albumId = cleanedAlbum
        ? resolveEntityNames(createdEntities, 'album', [cleanedAlbum], current?.albumEntityId ? [current.albumEntityId] : [], entityIndex)[0]
        : undefined;
      await Promise.all([
        ...(createdEntities.length > 0 ? [appDatabase.local_library_entities.bulkPut(createdEntities)] : []),
        appDatabase.local_library_assignments.put(createLocalLibraryAssignment(songId, artistIds, albumId, 'manual')),
      ]);
      return song;
    },
  );
};

export const restoreImportedMetadata = async (
  songId: string,
  songPatch: Partial<LocalSong> = {},
): Promise<LocalSong | undefined> => appDatabase.transaction(
  'rw',
  [appDatabase.local_music, appDatabase.local_library_entities, appDatabase.local_library_assignments],
  async () => {
    const song = await appDatabase.local_music.get(songId);
    if (!song) return undefined;
    const restored: LocalSong = {
      ...song,
      ...songPatch,
      title: song.importedMetadata.title,
      titleOrigin: 'import',
    };
    const current = await appDatabase.local_library_assignments.get(songId);
    const importedArtists = getImportedArtistNames(restored);
    const albumName = getImportedAlbumName(restored);
    const normalizedNames = collectNormalizedNames([
      ...importedArtists,
      ...(albumName ? [albumName] : []),
    ]);
    const preferredIds = [
      ...(current?.artistEntityIds || []),
      ...(albumName && current?.albumEntityId ? [current.albumEntityId] : []),
    ];
    const entityIndex = normalizedNames.length > 0
      ? await prefetchEntityIndexForNames(normalizedNames, preferredIds)
      : emptyEntityIndex();
    const createdEntities: LocalLibraryEntity[] = [];
    const artistEntityIds = resolveEntityNames(
      createdEntities,
      'artist',
      importedArtists,
      current?.artistEntityIds,
      entityIndex,
    );
    const albumEntityId = albumName
      ? resolveEntityNames(createdEntities, 'album', [albumName], current?.albumEntityId ? [current.albumEntityId] : [], entityIndex)[0]
      : undefined;
    await Promise.all([
      appDatabase.local_music.put(sanitizeLocalSongForStorage(restored)),
      ...(createdEntities.length > 0 ? [appDatabase.local_library_entities.bulkPut(createdEntities)] : []),
      appDatabase.local_library_assignments.put(createLocalLibraryAssignment(
        songId,
        artistEntityIds,
        albumEntityId,
        'import',
      )),
    ]);
    return restored;
  },
);

const getAssignmentEntityIds = (assignment: LocalLibraryAssignment): string[] => [
  ...assignment.artistEntityIds,
  ...(assignment.albumEntityId ? [assignment.albumEntityId] : []),
];

// Must be called with non-empty seedEntityIds inside a Dexie transaction so it always issues a Dexie request.
const collectOrphanedEntityIdsByIndex = async (
  seedEntityIds: string[],
  deletedSongIdSet: Set<string>,
): Promise<string[]> => {
  const entitiesById = new Map<string, LocalLibraryEntity>();
  const missingIds = new Set<string>();
  const pendingOf = (ids: Iterable<string>) =>
    Array.from(new Set(ids)).filter(id => Boolean(id) && !entitiesById.has(id) && !missingIds.has(id));

  // Walk upward along mergedInto from deleted assignment references to find all affected family roots.
  let pending = pendingOf(seedEntityIds);
  while (pending.length > 0) {
    const requested = pending;
    const rows = await appDatabase.local_library_entities.bulkGet(requested);
    const nextMerged: string[] = [];
    requested.forEach((id, position) => {
      const entity = rows[position];
      if (entity) {
        entitiesById.set(id, entity);
        if (entity.mergedInto) nextMerged.push(entity.mergedInto);
      } else {
        missingIds.add(id);
      }
    });
    pending = pendingOf(nextMerged);
  }

  const resolveEntityId = (entityId: string) => followEntityRedirect(entityId, entitiesById) || entityId;
  const affectedRootIds = new Set(seedEntityIds.map(resolveEntityId));

  // Walk downward via the mergedInto index to gather every entity belonging to any affected family.
  const visitedFamilyIds = new Set<string>(affectedRootIds);
  let frontier = Array.from(affectedRootIds);
  while (frontier.length > 0) {
    const children = await appDatabase.local_library_entities
      .where('mergedInto')
      .anyOf(frontier)
      .toArray();
    const nextFrontier: string[] = [];
    children.forEach(child => {
      entitiesById.set(child.id, child);
      if (!visitedFamilyIds.has(child.id)) {
        visitedFamilyIds.add(child.id);
        nextFrontier.push(child.id);
      }
    });
    frontier = nextFrontier;
  }

  // Also include any seed entities already loaded that resolve to an affected root.
  const familyEntityIds = Array.from(new Set([...visitedFamilyIds, ...entitiesById.keys()]))
    .filter(id => affectedRootIds.has(resolveEntityId(id)));
  if (familyEntityIds.length === 0) return [];

  const rootByEntityId = new Map<string, string>();
  familyEntityIds.forEach(id => {
    rootByEntityId.set(id, resolveEntityId(id));
  });

  // Check remaining assignments referencing any member of the affected families using indexes.
  const [artistRefs, albumRefs] = await Promise.all([
    appDatabase.local_library_assignments.where('artistEntityIds').anyOf(familyEntityIds).toArray(),
    appDatabase.local_library_assignments.where('albumEntityId').anyOf(familyEntityIds).toArray(),
  ]);

  const referencedRootIds = new Set<string>();
  const recordReferences = (assignments: LocalLibraryAssignment[]) => {
    assignments.forEach(assignment => {
      if (deletedSongIdSet.has(assignment.songId)) return;
      getAssignmentEntityIds(assignment).forEach(entityId => {
        const rootId = rootByEntityId.get(entityId);
        if (rootId) referencedRootIds.add(rootId);
      });
    });
  };
  recordReferences(artistRefs);
  recordReferences(albumRefs);

  return familyEntityIds.filter(id => {
    if (!entitiesById.has(id)) return false;
    const rootId = rootByEntityId.get(id);
    return Boolean(rootId && affectedRootIds.has(rootId) && !referencedRootIds.has(rootId));
  });
};

// Deletes songs and assignments atomically, then removes only entity families with no remaining members.
const deleteSongRecords = async (songIds: string[]): Promise<void> => {
  const uniqueSongIds = Array.from(new Set(songIds));
  if (uniqueSongIds.length === 0) return;
  let deletedCoverAssetIds: string[] = [];

  await appDatabase.transaction(
    'rw',
    [
      appDatabase.local_music,
      appDatabase.local_library_entities,
      appDatabase.local_library_assignments,
    ],
    async () => {
      const deletedSongIdSet = new Set(uniqueSongIds);
      const [deletedSongs, deletedAssignments] = await Promise.all([
        appDatabase.local_music.bulkGet(uniqueSongIds),
        appDatabase.local_library_assignments.bulkGet(uniqueSongIds),
      ]);
      const seedEntityIds = Array.from(new Set(
        deletedAssignments
          .filter((assignment): assignment is LocalLibraryAssignment => Boolean(assignment))
          .flatMap(getAssignmentEntityIds),
      ));
      const orphanedEntityIds = seedEntityIds.length > 0
        ? await collectOrphanedEntityIdsByIndex(seedEntityIds, deletedSongIdSet)
        : [];
      deletedCoverAssetIds = deletedSongs.flatMap(song => song?.localCoverAssetId ? [song.localCoverAssetId] : []);

      await Promise.all([
        appDatabase.local_music.bulkDelete(uniqueSongIds),
        appDatabase.local_library_assignments.bulkDelete(uniqueSongIds),
        ...(orphanedEntityIds.length > 0 ? [appDatabase.local_library_entities.bulkDelete(orphanedEntityIds)] : []),
      ]);
    },
  );
  await deleteUnreferencedLocalCoverAssets(deletedCoverAssetIds);
};

export const deleteSongAssignment = async (songId: string): Promise<void> => deleteSongRecords([songId]);

export const deleteSongAssignments = async (songIds: string[]): Promise<void> => deleteSongRecords(songIds);
