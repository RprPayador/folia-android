import type {
  LocalLibraryAssignment,
  LocalLibraryAssignmentOrigin,
  LocalLibraryEntity,
} from '../types/localLibrary';
import { followEntityRedirect, type LocalLibraryIndex } from '../utils/localLibraryIndex';
import { resolveLocalLibraryEntity } from '../utils/localLibraryResolver';

// src/services/localLibraryCatalogInternals.ts
// Shares identity creation, redirect resolution, and assignment construction across focused catalog transaction modules.

export interface EntityBulkGetter {
    bulkGet(keys: string[]): Promise<Array<LocalLibraryEntity | undefined>>;
}

export interface ResolvedEntityLookup {
    entitiesById: Map<string, LocalLibraryEntity>;
    resolveEntityId: (entityId: string) => string | undefined;
    resolveEntity: (entityId: string) => LocalLibraryEntity | undefined;
}

// Loads only the requested entities and their upward mergedInto chains in batched bulkGet calls with cycle protection.
export const loadEntitiesWithRedirects = async (
    entitiesTable: EntityBulkGetter,
    seedEntityIds: Iterable<string>,
    entitiesById: Map<string, LocalLibraryEntity> = new Map(),
): Promise<Map<string, LocalLibraryEntity>> => {
    const visitedIds = new Set<string>();
    const collectPending = (ids: Iterable<string>): string[] => {
        const pending: string[] = [];
        const queue = Array.from(ids);
        while (queue.length > 0) {
            const id = queue.shift();
            if (!id || visitedIds.has(id)) continue;
            visitedIds.add(id);
            const existing = entitiesById.get(id);
            if (existing) {
                if (existing.mergedInto && !visitedIds.has(existing.mergedInto)) {
                    queue.push(existing.mergedInto);
                }
            } else {
                pending.push(id);
            }
        }
        return pending;
    };

    let pending = collectPending(seedEntityIds);
    while (pending.length > 0) {
        const rows = await entitiesTable.bulkGet(pending);
        const nextMerged: string[] = [];
        pending.forEach((id, position) => {
            const entity = rows[position];
            if (!entity) return;
            entitiesById.set(id, entity);
            if (entity.mergedInto) nextMerged.push(entity.mergedInto);
        });
        pending = collectPending(nextMerged);
    }

    return entitiesById;
};

// Loads the needed redirect chains inside a transaction and returns bound redirect resolvers.
export const resolveEntitiesWithRedirects = async (
    entitiesTable: EntityBulkGetter,
    seedEntityIds: Iterable<string>,
    entitiesById: Map<string, LocalLibraryEntity> = new Map(),
): Promise<ResolvedEntityLookup> => {
    await loadEntitiesWithRedirects(entitiesTable, seedEntityIds, entitiesById);
    const resolveEntityId = (entityId: string) => followEntityRedirect(entityId, entitiesById);
    const resolveEntity = (entityId: string) => {
        const resolvedId = resolveEntityId(entityId);
        return resolvedId ? entitiesById.get(resolvedId) : undefined;
    };
    return {
        entitiesById,
        resolveEntityId,
        resolveEntity,
    };
};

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

