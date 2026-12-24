import type {
  LocalLibraryAssignment,
  LocalLibraryAssignmentOrigin,
  LocalLibraryEntity,
} from '../types/localLibrary';
import type { LocalLibraryIndex } from '../utils/localLibraryIndex';
import { resolveLocalLibraryEntity } from '../utils/localLibraryResolver';

// src/services/localLibraryCatalogInternals.ts
// Shares identity creation and assignment construction across focused catalog transaction modules.

export const createLocalLibraryEntityId = () => (
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `local-entity-${Date.now()}-${Math.random().toString(36).slice(2)}`
);

export const appendUnique = <T>(values: T[]): T[] => Array.from(new Set(values));

export const resolveEntityNames = (
  entities: LocalLibraryEntity[],
  kind: 'artist' | 'album',
  names: string[],
  preferredEntityIds: string[] = [],
  preparedIndex?: LocalLibraryIndex,
): string[] => {
  const ids: string[] = [];
  names.forEach(name => {
    const resolved = resolveLocalLibraryEntity({
      entities,
      index: preparedIndex,
      kind,
      name,
      preferredEntityIds,
      createId: createLocalLibraryEntityId,
    });
    if (!resolved) return;
    if (resolved.created) {
      entities.push(resolved.entity);
      if (preparedIndex) {
        preparedIndex.entitiesById.set(resolved.entity.id, resolved.entity);
        resolved.entity.normalizedAliases.forEach(alias => {
          const key = `${resolved.entity.kind}:${alias}`;
          const existing = preparedIndex.entityIdsByAlias.get(key);
          if (existing) existing.push(resolved.entity.id);
          else preparedIndex.entityIdsByAlias.set(key, [resolved.entity.id]);
        });
      }
    }
    ids.push(resolved.entity.id);
  });
  return appendUnique(ids);
};

export const createLocalLibraryAssignment = (
  songId: string,
  artistEntityIds: string[],
  albumEntityId: string | undefined,
  origin: LocalLibraryAssignmentOrigin,
): LocalLibraryAssignment => ({
  songId,
  artistEntityIds,
  artistOrigin: origin,
  albumEntityId,
  albumOrigin: origin,
  updatedAt: Date.now(),
});

