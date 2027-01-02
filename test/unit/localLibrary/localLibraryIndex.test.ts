import { describe, expect, it } from 'vitest';
import type { LocalLibraryAssignment, LocalLibraryEntity } from '../../../src/types/localLibrary';
import { buildLocalLibraryIndex } from '../../../src/utils/localLibraryIndex';

// test/unit/localLibrary/localLibraryIndex.test.ts
// Verifies two-level WeakMap reference caching and invalidation behavior of buildLocalLibraryIndex.

const createEntity = (id: string, kind: 'artist' | 'album', name: string): LocalLibraryEntity => ({
    id,
    kind,
    displayName: name,
    aliases: [name],
    normalizedAliases: [name.toLowerCase()],
    createdAt: 1,
    updatedAt: 1,
});

const createAssignment = (songId: string, artistEntityIds: string[], albumEntityId?: string): LocalLibraryAssignment => ({
    songId,
    artistEntityIds,
    artistOrigin: 'import',
    albumEntityId,
    albumOrigin: 'import',
    updatedAt: 1,
});

describe('buildLocalLibraryIndex WeakMap cache', () => {
    it('returns the exact same index instance for repeated calls with the same (entities, assignments) references', () => {
        const entities = [
            createEntity('artist-1', 'artist', 'Artist One'),
            createEntity('album-1', 'album', 'Album One'),
        ];
        const assignments = [createAssignment('song-1', ['artist-1'], 'album-1')];

        const first = buildLocalLibraryIndex(entities, assignments);
        const second = buildLocalLibraryIndex(entities, assignments);

        expect(second).toBe(first);
        expect(first.entitiesById.get('artist-1')?.displayName).toBe('Artist One');
        expect(first.assignmentsBySongId.get('song-1')?.albumEntityId).toBe('album-1');
    });

    it('reuses cached index when assignments is omitted via the shared empty sentinel', () => {
        const entities = [createEntity('artist-1', 'artist', 'Artist One')];

        const first = buildLocalLibraryIndex(entities);
        const second = buildLocalLibraryIndex(entities);

        expect(second).toBe(first);
        expect(first.assignmentsBySongId.size).toBe(0);
    });

    it('rebuilds and returns a new index when either entities or assignments reference changes', () => {
        const entitiesA = [createEntity('artist-1', 'artist', 'Artist One')];
        const entitiesB = [
            ...entitiesA,
            createEntity('artist-2', 'artist', 'Artist Two'),
        ];
        const assignmentsA = [createAssignment('song-1', ['artist-1'])];
        const assignmentsB = [
            ...assignmentsA,
            createAssignment('song-2', ['artist-2']),
        ];

        const base = buildLocalLibraryIndex(entitiesA, assignmentsA);
        const withNewAssignments = buildLocalLibraryIndex(entitiesA, assignmentsB);
        const withNewEntities = buildLocalLibraryIndex(entitiesB, assignmentsA);

        expect(withNewAssignments).not.toBe(base);
        expect(withNewAssignments.assignmentsBySongId.has('song-2')).toBe(true);
        expect(withNewEntities).not.toBe(base);
        expect(withNewEntities.entitiesById.has('artist-2')).toBe(true);
    });

    it('invalidates the cache safely if a legacy caller mutates array length in place', () => {
        const entities = [createEntity('artist-1', 'artist', 'Artist One')];
        const first = buildLocalLibraryIndex(entities);
        expect(first.entitiesById.size).toBe(1);

        entities.push(createEntity('artist-2', 'artist', 'Artist Two'));
        const second = buildLocalLibraryIndex(entities);

        expect(second).not.toBe(first);
        expect(second.entitiesById.size).toBe(2);
        expect(second.entitiesById.get('artist-2')?.displayName).toBe('Artist Two');
    });
});
