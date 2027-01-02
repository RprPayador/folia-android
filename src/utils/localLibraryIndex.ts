import type { LocalLibraryAssignment, LocalLibraryEntity, LocalLibraryEntityKind } from '../types/localLibrary';

// src/utils/localLibraryIndex.ts
// Builds reusable alias and assignment indexes for resolver and GridView adapters.

export interface LocalLibraryIndex {
  entitiesById: Map<string, LocalLibraryEntity>;
  entityIdsByAlias: Map<string, string[]>;
  assignmentsBySongId: Map<string, LocalLibraryAssignment>;
}

const EMPTY_ASSIGNMENTS_KEY: readonly LocalLibraryAssignment[] = [];

interface CachedLocalLibraryIndexEntry {
  index: LocalLibraryIndex;
  entitiesLength: number;
  assignmentsLength: number;
}

const localLibraryIndexCache = new WeakMap<
  LocalLibraryEntity[],
  WeakMap<readonly LocalLibraryAssignment[], CachedLocalLibraryIndexEntry>
>();

export const buildLocalLibraryIndex = (
  entities: LocalLibraryEntity[],
  assignments?: LocalLibraryAssignment[],
): LocalLibraryIndex => {
  const assignmentsKey: readonly LocalLibraryAssignment[] = assignments ?? EMPTY_ASSIGNMENTS_KEY;
  let byAssignments = localLibraryIndexCache.get(entities);
  const cached = byAssignments?.get(assignmentsKey);
  if (
    cached
    && cached.entitiesLength === entities.length
    && cached.assignmentsLength === assignmentsKey.length
  ) {
    return cached.index;
  }

  const entitiesById = new Map<string, LocalLibraryEntity>();
  const entityIdsByAlias = new Map<string, string[]>();
  for (const entity of entities) {
    entitiesById.set(entity.id, entity);
    for (const alias of entity.normalizedAliases) {
      const key = `${entity.kind}:${alias}`;
      const existing = entityIdsByAlias.get(key);
      if (existing) {
        existing.push(entity.id);
      } else {
        entityIdsByAlias.set(key, [entity.id]);
      }
    }
  }
  const assignmentsBySongId = new Map<string, LocalLibraryAssignment>();
  for (const assignment of assignmentsKey) {
    assignmentsBySongId.set(assignment.songId, assignment);
  }
  const index: LocalLibraryIndex = {
    entitiesById,
    entityIdsByAlias,
    assignmentsBySongId,
  };
  if (!byAssignments) {
    byAssignments = new WeakMap<readonly LocalLibraryAssignment[], CachedLocalLibraryIndexEntry>();
    localLibraryIndexCache.set(entities, byAssignments);
  }
  byAssignments.set(assignmentsKey, {
    index,
    entitiesLength: entities.length,
    assignmentsLength: assignmentsKey.length,
  });
  return index;
};

export const followEntityRedirect = (
  entityId: string,
  entitiesById: Map<string, LocalLibraryEntity>,
): string | undefined => {
  let current = entitiesById.get(entityId);
  if (!current?.mergedInto) return current?.id;
  const visited = new Set<string>();
  while (current?.mergedInto && !visited.has(current.id)) {
    visited.add(current.id);
    current = entitiesById.get(current.mergedInto);
  }
  return current?.id;
};

export const getActiveEntities = (
  entities: LocalLibraryEntity[],
  kind?: LocalLibraryEntityKind,
) => entities.filter(entity => !entity.mergedInto && (!kind || entity.kind === kind));

