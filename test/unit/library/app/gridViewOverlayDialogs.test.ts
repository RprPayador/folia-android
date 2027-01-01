import { describe, expect, it } from 'vitest';
import type { LocalLibraryAssignment, LocalLibraryEntity, LocalSong } from '@/types';
import {
    EMPTY_LOCAL_ENTITIES,
    EMPTY_LOCAL_SONGS,
    buildLocalSongsById,
    resolveCoverEditingSongs,
    resolveEditingEntitySongs,
    resolveMatchingSong,
    resolveOrganizingFolderSongs,
    resolveSameKindEntities,
} from '@/library/app/gridViewOverlayDialogs';

// test/unit/library/app/gridViewOverlayDialogs.test.ts
// Covers pure dialog selectors, edge cases, and O(M + N) complexity guarantees for GridViewOverlayHost.

const createLocalSong = (id: string, title = id): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Library/Album/${id}.flac`,
    duration: 180_000,
    fileSize: 1024,
    mimeType: 'audio/flac',
    addedAt: 1,
    title,
    titleOrigin: 'import',
    importedMetadata: {
        title,
        titleSource: 'filename',
        artistNames: ['Artist'],
    },
});

const createEntity = (id: string, kind: 'album' | 'artist', name = id): LocalLibraryEntity => ({
    id,
    kind,
    displayName: name,
    aliases: [],
    normalizedAliases: [],
    createdAt: 1,
    updatedAt: 1,
});

const createAssignment = (
    songId: string,
    artistEntityIds: string[],
    albumEntityId?: string,
): LocalLibraryAssignment => ({
    songId,
    artistEntityIds,
    artistOrigin: 'import',
    albumEntityId,
    albumOrigin: 'import',
    updatedAt: 1,
});

describe('gridViewOverlayDialogs', () => {
    it('exports frozen shared empty arrays for closed dialog states', () => {
        expect(EMPTY_LOCAL_SONGS).toEqual([]);
        expect(Object.isFrozen(EMPTY_LOCAL_SONGS)).toBe(true);
        expect(EMPTY_LOCAL_ENTITIES).toEqual([]);
        expect(Object.isFrozen(EMPTY_LOCAL_ENTITIES)).toBe(true);
    });

    it('short-circuits editing entity resolution when closed even if assignments have undefined albumEntityId', () => {
        let assignmentReads = 0;
        let songReads = 0;
        const assignment = createAssignment('song-1', ['artist-1'], undefined);
        Object.defineProperty(assignment, 'albumEntityId', {
            get() {
                assignmentReads += 1;
                return undefined;
            },
            enumerable: true,
        });
        const song = createLocalSong('song-1');
        Object.defineProperty(song, 'id', {
            get() {
                songReads += 1;
                return 'song-1';
            },
            enumerable: true,
        });

        expect(resolveEditingEntitySongs(undefined, [assignment], [song])).toBe(EMPTY_LOCAL_SONGS);
        expect(resolveSameKindEntities(undefined, [createEntity('artist-1', 'artist')])).toBe(EMPTY_LOCAL_ENTITIES);
        expect(assignmentReads).toBe(0);
        expect(songReads).toBe(0);
    });

    it('resolves artist and album entity member songs in localSongs order and filters same-kind entities', () => {
        const song1 = createLocalSong('song-1');
        const song2 = createLocalSong('song-2');
        const song3 = createLocalSong('song-3');
        const artist1 = createEntity('artist-1', 'artist');
        const artist2 = createEntity('artist-2', 'artist');
        const album1 = createEntity('album-1', 'album');
        const albumEmpty = createEntity('album-empty', 'album');

        const assignments = [
            createAssignment('song-3', ['artist-1'], 'album-1'),
            createAssignment('song-1', ['artist-1', 'artist-2'], undefined),
            createAssignment('song-2', ['artist-2'], 'album-1'),
        ];

        expect(resolveEditingEntitySongs(artist1, assignments, [song1, song2, song3])).toEqual([song1, song3]);
        expect(resolveEditingEntitySongs(album1, assignments, [song1, song2, song3])).toEqual([song2, song3]);
        expect(resolveEditingEntitySongs(albumEmpty, assignments, [song1, song2, song3])).toBe(EMPTY_LOCAL_SONGS);
        expect(resolveSameKindEntities(artist1, [artist1, album1, artist2])).toEqual([artist1, artist2]);
    });

    it('resolves organizing folder and cover editing songs in declared songIds order while filtering missing ids', () => {
        const song1 = createLocalSong('song-1', 'First');
        const song1Dup = createLocalSong('song-1', 'Duplicate');
        const song2 = createLocalSong('song-2', 'Second');
        const localSongsById = buildLocalSongsById([song1, song1Dup, song2]);

        expect(resolveOrganizingFolderSongs(null, localSongsById)).toBe(EMPTY_LOCAL_SONGS);
        expect(resolveOrganizingFolderSongs({ songIds: ['song-2', 'missing', 'song-1'] }, null)).toBe(EMPTY_LOCAL_SONGS);
        expect(resolveOrganizingFolderSongs({ songIds: ['song-2', 'missing', 'song-1'] }, localSongsById)).toEqual([song2, song1]);

        expect(resolveCoverEditingSongs(null, localSongsById)).toBe(EMPTY_LOCAL_SONGS);
        expect(resolveCoverEditingSongs({ songIds: ['song-2', 'missing', 'song-1'] }, localSongsById)).toEqual([song2, song1]);

        expect(resolveMatchingSong(null, localSongsById)).toBeUndefined();
        expect(resolveMatchingSong('song-1', null)).toBeUndefined();
        expect(resolveMatchingSong('song-1', localSongsById)).toBe(song1);
        expect(resolveMatchingSong('missing', localSongsById)).toBeUndefined();
    });

    it('keeps organizing folder lookup linear O(N + M) instead of quadratic O(M * N) at N=10,000, M=2,000', () => {
        const totalSongs = 10_000;
        const folderSize = 2_000;
        let idReads = 0;

        const localSongs: LocalSong[] = Array.from({ length: totalSongs }, (_, index) => {
            const rawId = `song-${index}`;
            const song = createLocalSong(rawId);
            Object.defineProperty(song, 'id', {
                get() {
                    idReads += 1;
                    return rawId;
                },
                enumerable: true,
            });
            return song;
        });

        const folderSongIds = Array.from({ length: folderSize }, (_, index) => `song-${totalSongs - 1 - index}`);

        const start = performance.now();
        const localSongsById = buildLocalSongsById(localSongs);
        const resolved = resolveOrganizingFolderSongs({ songIds: folderSongIds }, localSongsById);
        const elapsedMs = performance.now() - start;

        expect(resolved).toHaveLength(folderSize);
        expect(resolved[0].id).toBe(`song-${totalSongs - 1}`);
        expect(resolved[folderSize - 1].id).toBe(`song-${totalSongs - folderSize}`);
        // Index build reads each song.id twice (has + set); nested .find() would perform >18,000,000 reads.
        expect(idReads).toBeLessThanOrEqual(totalSongs * 2 + 10);
        expect(elapsedMs).toBeLessThan(250);
    });
});
