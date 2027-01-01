import type { LocalLibraryAssignment, LocalLibraryEntity, LocalSong } from '../../types';
import type { LocalGridViewCollectionDescriptor } from '../core/collection/collection.contract';

// src/library/app/gridViewOverlayDialogs.ts
// Pure selectors and shared song-id indexing for GridViewOverlayHost modal dialogs.

export const EMPTY_LOCAL_SONGS: LocalSong[] = [];
Object.freeze(EMPTY_LOCAL_SONGS);

export const EMPTY_LOCAL_ENTITIES: LocalLibraryEntity[] = [];
Object.freeze(EMPTY_LOCAL_ENTITIES);

/** Builds a songId -> LocalSong index while preserving Array.prototype.find first-match semantics. */
export const buildLocalSongsById = (localSongs: readonly LocalSong[]): Map<string, LocalSong> => {
    const songsById = new Map<string, LocalSong>();
    for (const song of localSongs) {
        if (!songsById.has(song.id)) {
            songsById.set(song.id, song);
        }
    }
    return songsById;
};

const resolveSongsByIds = (
    songIds: readonly string[],
    localSongsById: ReadonlyMap<string, LocalSong> | null,
): LocalSong[] => {
    if (!localSongsById || songIds.length === 0) return EMPTY_LOCAL_SONGS;
    const resolved: LocalSong[] = [];
    for (const songId of songIds) {
        const song = localSongsById.get(songId);
        if (song) {
            resolved.push(song);
        }
    }
    return resolved.length > 0 ? resolved : EMPTY_LOCAL_SONGS;
};

/** Resolves member songs for the currently edited entity without scanning when no entity is open. */
export const resolveEditingEntitySongs = (
    editingEntity: LocalLibraryEntity | undefined,
    assignments: readonly LocalLibraryAssignment[],
    localSongs: readonly LocalSong[],
): LocalSong[] => {
    if (!editingEntity) return EMPTY_LOCAL_SONGS;
    const memberIds = new Set<string>();
    if (editingEntity.kind === 'artist') {
        for (const assignment of assignments) {
            if (assignment.artistEntityIds.includes(editingEntity.id)) {
                memberIds.add(assignment.songId);
            }
        }
    } else {
        for (const assignment of assignments) {
            if (assignment.albumEntityId === editingEntity.id) {
                memberIds.add(assignment.songId);
            }
        }
    }
    if (memberIds.size === 0) return EMPTY_LOCAL_SONGS;
    return localSongs.filter(song => memberIds.has(song.id));
};

/** Filters entities of the same kind for the entity editor dialog, short-circuiting when closed. */
export const resolveSameKindEntities = (
    editingEntity: LocalLibraryEntity | undefined,
    entities: readonly LocalLibraryEntity[],
): LocalLibraryEntity[] => {
    if (!editingEntity) return EMPTY_LOCAL_ENTITIES;
    return entities.filter(entity => entity.kind === editingEntity.kind);
};

/** Resolves folder songs in declared songIds order using the shared songId map. */
export const resolveOrganizingFolderSongs = (
    organizingFolder: Pick<LocalGridViewCollectionDescriptor, 'songIds'> | null | undefined,
    localSongsById: ReadonlyMap<string, LocalSong> | null,
): LocalSong[] => {
    if (!organizingFolder) return EMPTY_LOCAL_SONGS;
    return resolveSongsByIds(organizingFolder.songIds, localSongsById);
};

/** Resolves cover-dialog songs in declared songIds order using the shared songId map. */
export const resolveCoverEditingSongs = (
    coverEditingTarget: Pick<LocalGridViewCollectionDescriptor, 'songIds'> | null | undefined,
    localSongsById: ReadonlyMap<string, LocalSong> | null,
): LocalSong[] => {
    if (!coverEditingTarget) return EMPTY_LOCAL_SONGS;
    return resolveSongsByIds(coverEditingTarget.songIds, localSongsById);
};

/** Resolves the song currently open in the metadata match dialog via O(1) map lookup. */
export const resolveMatchingSong = (
    matchingSongId: string | null | undefined,
    localSongsById: ReadonlyMap<string, LocalSong> | null,
): LocalSong | undefined => {
    if (!matchingSongId || !localSongsById) return undefined;
    return localSongsById.get(matchingSongId);
};
