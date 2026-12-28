import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import {
    applyMatchedMetadata,
    applyManualMetadata,
    assignImportedSongs,
    deleteSongAssignment,
    deleteSongAssignments,
    ensureLocalLibraryInitialized,
    mergeEntities,
    moveEntityMembersToExistingEntity,
    restoreImportedMetadata,
    setEntityDisplayName,
    splitArtistEntityToTargets,
    splitEntity,
} from '../../../src/services/localLibraryCatalogService';
import type { LocalSong } from '../../../src/types';

// test/unit/localLibrary/localLibraryCatalogService.test.ts
// Verifies folder album heuristics, structured matches, protected origins, merge/split, and rollback.

type SongPatch = Partial<LocalSong> & { artist?: string; album?: string };
const song = (id: string, patch: SongPatch = {}): LocalSong => {
    const { artist = 'Local Artist', album = 'Shared Album', importedMetadata, ...rest } = patch;
    return {
        id,
        fileName: `${id}.flac`,
        filePath: `Library/Album/${id}.flac`,
        folderName: 'Library',
        title: id,
        titleOrigin: 'import',
        importedMetadata: importedMetadata || {
            title: id,
            titleSource: 'filename',
            artistNames: artist ? [artist] : [],
            albumName: album,
        },
        duration: 1,
        fileSize: 1,
        mimeType: 'audio/flac',
        addedAt: 1,
        ...rest,
    };
};

describe('localLibraryCatalogService', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await appDatabase.delete();
    });

    it('groups same-folder same-name albums even when track artists differ', async () => {
        await assignImportedSongs([
            song('one', { artist: 'Artist One' }),
            song('two', { artist: 'Artist Two' }),
        ]);
        const assignments = await appDatabase.local_library_assignments.toArray();
        expect(assignments[0]?.albumEntityId).toBeTruthy();
        expect(assignments[1]?.albumEntityId).toBe(assignments[0]?.albumEntityId);
        expect(assignments[0]?.artistEntityIds).not.toEqual(assignments[1]?.artistEntityIds);
    });

    it('assigns semicolon/slash-separated imported and manual artists as separate entities', async () => {
        await assignImportedSongs([song('duet', { artist: '小山百代/三森すずこ' })]);
        expect((await appDatabase.local_library_assignments.get('duet'))?.artistEntityIds).toHaveLength(2);

        await applyManualMetadata('duet', ['佐藤日向；岩田陽葵'], 'Shared Album');
        const assignment = await appDatabase.local_library_assignments.get('duet');
        expect(assignment?.artistEntityIds).toHaveLength(2);
        expect(assignment?.artistOrigin).toBe('manual');
        const artists = await appDatabase.local_library_entities.bulkGet(assignment?.artistEntityIds || []);
        expect(artists.map(entity => entity?.displayName)).toEqual(['佐藤日向', '岩田陽葵']);
    });

    it('does not rewrite existing assignments during initialization', async () => {
        const joinedEntity = {
            id: 'joined-artist',
            kind: 'artist' as const,
            displayName: '小山百代/三森すずこ',
            aliases: ['小山百代/三森すずこ'],
            normalizedAliases: ['小山百代/三森すずこ'],
            createdAt: 1,
            updatedAt: 1,
        };
        await appDatabase.local_music.bulkPut([
            song('legacy-duet', { artist: '小山百代/三森すずこ' }),
            song('explicit-split', { artist: '小山百代/三森すずこ' }),
        ]);
        await appDatabase.local_library_entities.put(joinedEntity);
        await appDatabase.local_library_assignments.bulkPut([
            {
                songId: 'legacy-duet',
                artistEntityIds: [joinedEntity.id],
                artistOrigin: 'import',
                albumOrigin: 'import',
                updatedAt: 1,
            },
            {
                songId: 'explicit-split',
                artistEntityIds: [joinedEntity.id],
                artistOrigin: 'split',
                albumOrigin: 'import',
                updatedAt: 1,
            },
        ]);

        await ensureLocalLibraryInitialized();

        expect((await appDatabase.local_library_assignments.get('legacy-duet'))?.artistEntityIds).toEqual([joinedEntity.id]);
        expect((await appDatabase.local_library_assignments.get('explicit-split'))?.artistEntityIds).toEqual([joinedEntity.id]);
    });

    it('creates separate structured matched artist assignments', async () => {
        await assignImportedSongs([song('duet')]);
        await applyMatchedMetadata('duet', {
            source: 'netease',
            songId: 1,
            artists: [{ id: 1, name: 'Artist One' }, { id: 2, name: 'Artist Two' }],
            album: { id: 10, name: 'Online Album' },
        });
        const assignment = await appDatabase.local_library_assignments.get('duet');
        const stored = await appDatabase.local_music.get('duet');
        expect(assignment?.artistOrigin).toBe('auto-match');
        expect(assignment?.artistEntityIds).toHaveLength(2);
        expect(stored?.onlineMetadata?.artists).toEqual([
            { id: 1, name: 'Artist One' },
            { id: 2, name: 'Artist Two' },
        ]);
    });

    it('drops an automatic match write-back once the song has been marked as instrumental', async () => {
        await assignImportedSongs([song('marked')]);
        // 自动匹配开始时拿到的旧快照；匹配途中用户标记了纯音乐。
        const stale = { ...(await appDatabase.local_music.get('marked'))!, markedPureMusic: undefined };
        await applyMatchedMetadata('marked', {}, {
            lyricsOnly: true,
            songPatch: { markedPureMusic: true, matchedIsPureMusic: true, lyricsSource: 'online', hasManualLyricSelection: true },
        });
        const assignmentBefore = await appDatabase.local_library_assignments.get('marked');

        await applyMatchedMetadata('marked', {
            source: 'netease',
            songId: 5,
            title: 'Auto Title',
            artists: [{ id: 5, name: 'Auto Artist' }],
            album: { id: 6, name: 'Auto Album' },
        }, {
            songPatch: { ...stale, matchedLyrics: { lines: [], isWordByWord: false }, matchedIsPureMusic: false },
            skipIfMarkedPureMusic: true,
        });

        const stored = await appDatabase.local_music.get('marked');
        expect(stored).toMatchObject({ markedPureMusic: true, matchedIsPureMusic: true, lyricsSource: 'online', hasManualLyricSelection: true });
        expect(stored?.matchedLyrics).toBeUndefined();
        expect(stored?.onlineMetadata).toBeUndefined();
        expect(await appDatabase.local_library_assignments.get('marked')).toEqual(assignmentBefore);
    });

    it('leaves online metadata, cover choice and artist assignments untouched for a lyrics-only patch without metadata', async () => {
        await assignImportedSongs([song('lyrics-only')]);
        await applyMatchedMetadata('lyrics-only', {
            source: 'netease',
            songId: 1,
            artists: [{ id: 1, name: 'Online Artist' }],
            album: { id: 10, name: 'Online Album' },
            coverUrl: 'https://example.com/cover.jpg',
        }, { songPatch: { useOnlineCover: true } });
        const before = await appDatabase.local_library_assignments.get('lyrics-only');

        // AMLL 歌词匹配走的就是这条路径（见 resolveLyricMatchMetadataSelection）
        await applyMatchedMetadata('lyrics-only', {}, {
            lyricsOnly: true,
            songPatch: { matchedLyricsSource: 'amll', lyricsSource: 'online' },
        });

        const stored = await appDatabase.local_music.get('lyrics-only');
        expect(stored?.onlineMetadata).toMatchObject({
            songId: 1,
            artists: [{ id: 1, name: 'Online Artist' }],
            coverUrl: 'https://example.com/cover.jpg',
        });
        expect(stored?.useOnlineCover).toBe(true);
        expect(stored?.matchedLyricsSource).toBe('amll');
        expect(await appDatabase.local_library_assignments.get('lyrics-only')).toEqual(before);
    });

    it('does not overwrite matched assignments during a rescan import update', async () => {
        await assignImportedSongs([song('matched')]);
        await applyMatchedMetadata('matched', {
            artists: [{ name: 'Online Artist' }],
            album: { name: 'Online Album' },
        });
        const before = await appDatabase.local_library_assignments.get('matched');
        await assignImportedSongs([song('matched', { artist: 'Changed Tag', album: 'Changed Album' })]);
        expect(await appDatabase.local_library_assignments.get('matched')).toMatchObject({
            artistEntityIds: before?.artistEntityIds,
            albumEntityId: before?.albumEntityId,
            artistOrigin: 'auto-match',
            albumOrigin: 'auto-match',
        });
    });

    it('recovers a missing bootstrap marker without rewriting existing assignments', async () => {
        await assignImportedSongs([song('marker')]);
        await applyMatchedMetadata('marker', { artists: [{ name: 'Online Artist' }] });
        await appDatabase.api_cache.clear();
        await ensureLocalLibraryInitialized();
        expect(await appDatabase.local_library_assignments.get('marker')).toMatchObject({
            artistOrigin: 'auto-match',
        });
    });

    it('preserves the imported artist assignment when matched metadata only supplies an album', async () => {
        await assignImportedSongs([song('album-only')]);
        const imported = await appDatabase.local_library_assignments.get('album-only');
        await applyMatchedMetadata('album-only', { album: { name: 'Online Album' } });
        expect(await appDatabase.local_library_assignments.get('album-only')).toMatchObject({
            artistEntityIds: imported?.artistEntityIds,
            artistOrigin: 'import',
            albumOrigin: 'auto-match',
        });
    });

    it('protects manual artist relationships while filling an unprotected album', async () => {
        await assignImportedSongs([song('protected', { album: undefined })]);
        const imported = await appDatabase.local_library_assignments.get('protected');
        await appDatabase.local_library_assignments.update('protected', { artistOrigin: 'manual' });
        await applyMatchedMetadata('protected', {
            source: 'qq',
            songId: 'qq-song-mid',
            title: 'Online Title',
            artists: [{ id: 9, name: 'Online Artist' }],
            album: { id: 'qq-album', name: 'Online Album' },
        }, { protectOrigins: ['manual', 'split'] });
        expect(await appDatabase.local_library_assignments.get('protected')).toMatchObject({
            artistEntityIds: imported?.artistEntityIds,
            artistOrigin: 'manual',
            albumOrigin: 'auto-match',
        });
        expect(await appDatabase.local_music.get('protected')).toMatchObject({
            title: 'Online Title',
            titleOrigin: 'auto-match',
            onlineMetadata: {
                source: 'qq',
                songId: 'qq-song-mid',
                albumId: 'qq-album',
                title: 'Online Title',
            },
        });
    });

    it('merges redirects then splits only selected members with split origin', async () => {
        await assignImportedSongs([
            song('one', { artist: 'First' }),
            song('two', { artist: 'Second' }),
        ]);
        const [one, two] = await appDatabase.local_library_assignments.toArray();
        await mergeEntities(one.artistEntityIds[0], [two.artistEntityIds[0]]);
        expect((await appDatabase.local_library_assignments.get('two'))?.artistEntityIds).toEqual([one.artistEntityIds[0]]);
        expect((await appDatabase.local_library_entities.get(two.artistEntityIds[0]))?.mergedInto).toBe(one.artistEntityIds[0]);

        const split = await splitEntity(one.artistEntityIds[0], ['two'], 'Second Again');
        expect(await appDatabase.local_library_assignments.get('one')).toMatchObject({ artistEntityIds: [one.artistEntityIds[0]] });
        expect(await appDatabase.local_library_assignments.get('two')).toMatchObject({
            artistEntityIds: [split.id],
            artistOrigin: 'split',
        });
    });

    it('moves selected album members into an existing album without merging either entity', async () => {
        await assignImportedSongs([
            song('source-one', { album: 'Source Album' }),
            song('source-two', { album: 'Source Album' }),
            song('target-one', { album: 'Target Album' }),
        ]);
        const sourceAssignment = await appDatabase.local_library_assignments.get('source-one');
        const targetAssignment = await appDatabase.local_library_assignments.get('target-one');
        const sourceAlbumId = sourceAssignment?.albumEntityId;
        const targetAlbumId = targetAssignment?.albumEntityId;
        expect(sourceAlbumId).toBeTruthy();
        expect(targetAlbumId).toBeTruthy();
        const entityCount = await appDatabase.local_library_entities.count();

        const target = await moveEntityMembersToExistingEntity(sourceAlbumId!, targetAlbumId!, ['source-one']);

        expect(target.id).toBe(targetAlbumId);
        expect(await appDatabase.local_library_assignments.get('source-one')).toMatchObject({
            albumEntityId: targetAlbumId,
            albumOrigin: 'split',
        });
        expect(await appDatabase.local_library_assignments.get('source-two')).toMatchObject({
            albumEntityId: sourceAlbumId,
        });
        expect((await appDatabase.local_library_entities.get(sourceAlbumId!))?.mergedInto).toBeUndefined();
        expect((await appDatabase.local_library_entities.get(targetAlbumId!))?.mergedInto).toBeUndefined();
        expect(await appDatabase.local_library_entities.count()).toBe(entityCount);
    });

    it('replaces all artist relationships with multiple existing and newly created targets', async () => {
        await assignImportedSongs([
            song('source', { artist: 'Source/Companion' }),
            song('target', { artist: 'Existing Target' }),
        ]);
        const sourceAssignment = await appDatabase.local_library_assignments.get('source');
        const targetAssignment = await appDatabase.local_library_assignments.get('target');
        const sourceEntityId = sourceAssignment?.artistEntityIds[0];
        const existingTargetId = targetAssignment?.artistEntityIds[0];

        const targets = await splitArtistEntityToTargets(sourceEntityId!, ['source'], [
            { entityId: existingTargetId!, displayName: 'Existing Target' },
            { displayName: 'New Target' },
        ], 'replace');

        expect(await appDatabase.local_library_assignments.get('source')).toMatchObject({
            artistEntityIds: targets.map(entity => entity.id),
            artistOrigin: 'split',
        });
        expect(targets.map(entity => entity.displayName)).toEqual(['Existing Target', 'New Target']);
    });

    it('appends multiple artist targets without removing current relationships', async () => {
        await assignImportedSongs([
            song('source', { artist: 'Source/Companion' }),
            song('target', { artist: 'Existing Target' }),
        ]);
        const sourceAssignment = await appDatabase.local_library_assignments.get('source');
        const targetAssignment = await appDatabase.local_library_assignments.get('target');
        const existingTargetId = targetAssignment?.artistEntityIds[0];

        const targets = await splitArtistEntityToTargets(sourceAssignment!.artistEntityIds[0], ['source'], [
            { entityId: existingTargetId!, displayName: 'Existing Target' },
            { displayName: 'New Target' },
        ], 'append');
        const updated = await appDatabase.local_library_assignments.get('source');

        expect(updated?.artistEntityIds).toEqual([
            ...sourceAssignment!.artistEntityIds,
            ...targets.map(entity => entity.id),
        ]);
        expect(updated?.artistOrigin).toBe('split');
    });

    it('keeps shared entities until their final member song is deleted', async () => {
        await assignImportedSongs([song('one'), song('two')]);
        const entityIds = (await appDatabase.local_library_assignments.get('one'))?.artistEntityIds || [];
        const albumEntityId = (await appDatabase.local_library_assignments.get('one'))?.albumEntityId;

        await deleteSongAssignment('one');

        expect(await appDatabase.local_music.get('one')).toBeUndefined();
        expect(await appDatabase.local_library_assignments.get('one')).toBeUndefined();
        expect(await appDatabase.local_library_entities.bulkGet([...entityIds, albumEntityId!]))
            .toEqual(expect.arrayContaining([...entityIds, albumEntityId].map(() => expect.any(Object))));

        await deleteSongAssignment('two');

        expect(await appDatabase.local_library_entities.count()).toBe(0);
    });

    it('keeps a shared cover asset until its final song reference is deleted', async () => {
        const assetId = `sha256:${'c'.repeat(64)}`;
        const cover = new Blob(['shared-cover'], { type: 'image/png' });
        await appDatabase.local_cover_assets.put({
            id: assetId,
            blob: cover,
            mimeType: cover.type,
            size: cover.size,
            createdAt: 1,
        });
        await assignImportedSongs([
            song('one', { localCoverAssetId: assetId, localCoverSource: 'embedded' }),
            song('two', { localCoverAssetId: assetId, localCoverSource: 'embedded' }),
        ]);

        await deleteSongAssignment('one');
        expect(await appDatabase.local_cover_assets.get(assetId)).toBeTruthy();

        await deleteSongAssignment('two');
        expect(await appDatabase.local_cover_assets.get(assetId)).toBeUndefined();
    });

    it('cleans the previous asset when a song changes to a different cover reference', async () => {
        const oldAssetId = `sha256:${'d'.repeat(64)}`;
        const newAssetId = `sha256:${'e'.repeat(64)}`;
        const cover = new Blob(['cover'], { type: 'image/png' });
        await appDatabase.local_cover_assets.bulkPut([
            { id: oldAssetId, blob: cover, mimeType: cover.type, size: cover.size, createdAt: 1 },
            { id: newAssetId, blob: cover, mimeType: cover.type, size: cover.size, createdAt: 2 },
        ]);
        await assignImportedSongs([song('changing-cover', { localCoverAssetId: oldAssetId })]);

        await assignImportedSongs([song('changing-cover', { localCoverAssetId: newAssetId })]);

        expect(await appDatabase.local_cover_assets.get(oldAssetId)).toBeUndefined();
        expect(await appDatabase.local_cover_assets.get(newAssetId)).toBeTruthy();
    });

    it('removes orphaned merged entity families after bulk song deletion', async () => {
        await assignImportedSongs([
            song('one', { artist: 'First' }),
            song('two', { artist: 'Second' }),
        ]);
        const [one, two] = await appDatabase.local_library_assignments.toArray();
        await mergeEntities(one.artistEntityIds[0], [two.artistEntityIds[0]]);

        await deleteSongAssignments(['one', 'two']);

        expect(await appDatabase.local_music.count()).toBe(0);
        expect(await appDatabase.local_library_assignments.count()).toBe(0);
        expect(await appDatabase.local_library_entities.count()).toBe(0);
    });

    it('rolls back song writes when an assignment write fails', async () => {
        vi.spyOn(appDatabase.local_library_assignments, 'bulkPut').mockRejectedValueOnce(new Error('forced failure'));
        await expect(assignImportedSongs([song('rollback')])).rejects.toThrow('forced failure');
        expect(await appDatabase.local_music.get('rollback')).toBeUndefined();
        expect(await appDatabase.local_library_entities.count()).toBe(0);
    });

    it('edits and restores metadata using indexed lookups without scanning or rewriting the full entity table', async () => {
        await assignImportedSongs([
            song('target', { artist: 'Artist One', album: 'Album One' }),
            song('other-1', { artist: 'Artist Two', album: 'Album Two' }),
            song('other-2', { artist: 'Artist Three', album: 'Album Three' }),
        ]);

        const entitiesToArray = vi.spyOn(appDatabase.local_library_entities, 'toArray');
        const entitiesBulkPut = vi.spyOn(appDatabase.local_library_entities, 'bulkPut');

        // Matching to already-existing entities should not scan all entities or write anything to local_library_entities.
        await applyMatchedMetadata('target', {
            source: 'netease',
            songId: 42,
            artists: [{ id: 2, name: 'Artist Two' }],
            album: { id: 20, name: 'Album Two' },
        });
        expect(entitiesToArray).not.toHaveBeenCalled();
        expect(entitiesBulkPut).not.toHaveBeenCalled();

        // Manual edit with duplicate new artist names should reuse the created entity and write only newly created rows.
        await applyManualMetadata('target', ['Brand New Artist', 'Brand New Artist'], 'Brand New Album');
        expect(entitiesToArray).not.toHaveBeenCalled();
        expect(entitiesBulkPut).toHaveBeenCalledTimes(1);
        expect(entitiesBulkPut.mock.calls[0]?.[0]).toHaveLength(2);
        const manualAssignment = await appDatabase.local_library_assignments.get('target');
        expect(manualAssignment?.artistEntityIds).toHaveLength(1);

        // Restoring imported metadata resolves back to existing imported entities without scanning or rewriting entities.
        entitiesBulkPut.mockClear();
        await restoreImportedMetadata('target');
        expect(entitiesToArray).not.toHaveBeenCalled();
        expect(entitiesBulkPut).not.toHaveBeenCalled();
        const restoredAssignment = await appDatabase.local_library_assignments.get('target');
        const restoredArtists = await appDatabase.local_library_entities.bulkGet(restoredAssignment?.artistEntityIds || []);
        expect(restoredArtists.map(entity => entity?.displayName)).toEqual(['Artist One']);
    });

    it('follows multi-hop mergedInto redirect chains during single-song metadata edits', async () => {
        await assignImportedSongs([
            song('s1', { artist: 'Alpha', album: 'Alb' }),
            song('s2', { artist: 'Beta', album: 'Alb' }),
            song('s3', { artist: 'Gamma', album: 'Alb' }),
        ]);
        const a1 = (await appDatabase.local_library_assignments.get('s1'))!.artistEntityIds[0];
        const a2 = (await appDatabase.local_library_assignments.get('s2'))!.artistEntityIds[0];
        const a3 = (await appDatabase.local_library_assignments.get('s3'))!.artistEntityIds[0];
        await mergeEntities(a2, [a1]);
        await mergeEntities(a3, [a2]);

        const entitiesToArray = vi.spyOn(appDatabase.local_library_entities, 'toArray');
        const entitiesBulkPut = vi.spyOn(appDatabase.local_library_entities, 'bulkPut');

        await applyManualMetadata('s3', ['Alpha'], 'Alb');

        expect(entitiesToArray).not.toHaveBeenCalled();
        expect(entitiesBulkPut).not.toHaveBeenCalled();
        expect((await appDatabase.local_library_assignments.get('s3'))?.artistEntityIds).toEqual([a3]);
    });

    it('deletes songs and cleans up orphaned redirect families without full table scans', async () => {
        await assignImportedSongs([
            song('one', { artist: 'First', album: 'Shared' }),
            song('two', { artist: 'Second', album: 'Shared' }),
            song('three', { artist: 'Third', album: 'Other' }),
        ]);
        const oneAssign = (await appDatabase.local_library_assignments.get('one'))!;
        const twoAssign = (await appDatabase.local_library_assignments.get('two'))!;
        await mergeEntities(oneAssign.artistEntityIds[0], [twoAssign.artistEntityIds[0]]);

        const assignmentsToArray = vi.spyOn(appDatabase.local_library_assignments, 'toArray');
        const entitiesToArray = vi.spyOn(appDatabase.local_library_entities, 'toArray');

        // Deleting only 'one' keeps the merged family alive because 'two' still references the root.
        await deleteSongAssignment('one');
        expect(assignmentsToArray).not.toHaveBeenCalled();
        expect(entitiesToArray).not.toHaveBeenCalled();
        expect(await appDatabase.local_library_entities.get(oneAssign.artistEntityIds[0])).toBeTruthy();
        expect(await appDatabase.local_library_entities.get(twoAssign.artistEntityIds[0])).toBeTruthy();

        // Deleting 'two' orphans the entire merged artist family and shared album, while keeping 'three' intact.
        await deleteSongAssignments(['two']);
        expect(assignmentsToArray).not.toHaveBeenCalled();
        expect(entitiesToArray).not.toHaveBeenCalled();
        expect(await appDatabase.local_library_entities.get(oneAssign.artistEntityIds[0])).toBeUndefined();
        expect(await appDatabase.local_library_entities.get(twoAssign.artistEntityIds[0])).toBeUndefined();
        expect(await appDatabase.local_library_entities.get(oneAssign.albumEntityId!)).toBeUndefined();
        expect(await appDatabase.local_library_entities.count()).toBe(2);
    });

    it('rejects blank names in setEntityDisplayName without modifying the entity', async () => {
        await assignImportedSongs([song('rename-blank', { artist: 'Original Artist', album: 'Original Album' })]);
        const assignment = await appDatabase.local_library_assignments.get('rename-blank');
        const artistId = assignment!.artistEntityIds[0];
        const before = await appDatabase.local_library_entities.get(artistId);
        expect(before).toBeTruthy();

        await expect(setEntityDisplayName(artistId, '')).rejects.toThrow('Entity display name cannot be empty');
        await expect(setEntityDisplayName(artistId, '   \t\n  ')).rejects.toThrow('Entity display name cannot be empty');

        expect(await appDatabase.local_library_entities.get(artistId)).toEqual(before);
    });

    it('updates displayName and updatedAt in setEntityDisplayName while deduplicating aliases and normalizedAliases', async () => {
        await assignImportedSongs([song('rename-valid', { artist: 'Original Artist', album: 'Original Album' })]);
        const assignment = await appDatabase.local_library_assignments.get('rename-valid');
        const artistId = assignment!.artistEntityIds[0];
        const before = (await appDatabase.local_library_entities.get(artistId))!;

        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(before.updatedAt + 1_000);
        await setEntityDisplayName(artistId, '  Renamed Artist  ');
        const renamed = (await appDatabase.local_library_entities.get(artistId))!;
        expect(renamed.displayName).toBe('Renamed Artist');
        expect(renamed.updatedAt).toBe(before.updatedAt + 1_000);
        expect(renamed.aliases).toEqual(['Original Artist', 'Renamed Artist']);
        expect(renamed.normalizedAliases).toEqual(['original artist', 'renamed artist']);

        // Case-only variant adds raw alias without duplicating normalizedAliases.
        nowSpy.mockReturnValue(before.updatedAt + 2_000);
        await setEntityDisplayName(artistId, 'renamed artist');
        const caseVariant = (await appDatabase.local_library_entities.get(artistId))!;
        expect(caseVariant.displayName).toBe('renamed artist');
        expect(caseVariant.updatedAt).toBe(before.updatedAt + 2_000);
        expect(caseVariant.aliases).toEqual(['Original Artist', 'Renamed Artist', 'renamed artist']);
        expect(caseVariant.normalizedAliases).toEqual(['original artist', 'renamed artist']);

        // Renaming back to an existing alias keeps both aliases and normalizedAliases deduplicated.
        nowSpy.mockReturnValue(before.updatedAt + 3_000);
        await setEntityDisplayName(artistId, 'Original Artist');
        const reverted = (await appDatabase.local_library_entities.get(artistId))!;
        expect(reverted.displayName).toBe('Original Artist');
        expect(reverted.updatedAt).toBe(before.updatedAt + 3_000);
        expect(reverted.aliases).toEqual(['Original Artist', 'Renamed Artist', 'renamed artist']);
        expect(reverted.normalizedAliases).toEqual(['original artist', 'renamed artist']);
    });

    it('rejects mergeEntities when target entity is missing and leaves database tables unchanged', async () => {
        await assignImportedSongs([
            song('merge-missing-1', { artist: 'Artist One', album: 'Album One' }),
            song('merge-missing-2', { artist: 'Artist Two', album: 'Album Two' }),
        ]);
        const assignment = (await appDatabase.local_library_assignments.get('merge-missing-1'))!;
        const entitiesBefore = await appDatabase.local_library_entities.toArray();
        const assignmentsBefore = await appDatabase.local_library_assignments.toArray();

        await expect(mergeEntities('non-existent-target', [assignment.artistEntityIds[0]]))
            .rejects.toThrow('Local library entity not found: non-existent-target');

        expect(await appDatabase.local_library_entities.toArray()).toEqual(entitiesBefore);
        expect(await appDatabase.local_library_assignments.toArray()).toEqual(assignmentsBefore);
    });

    it('rejects mergeEntities across different entity kinds and leaves database tables unchanged', async () => {
        await assignImportedSongs([
            song('merge-kind-1', { artist: 'Artist One', album: 'Album One' }),
        ]);
        const assignment = (await appDatabase.local_library_assignments.get('merge-kind-1'))!;
        const artistId = assignment.artistEntityIds[0];
        const albumId = assignment.albumEntityId!;
        const entitiesBefore = await appDatabase.local_library_entities.toArray();
        const assignmentsBefore = await appDatabase.local_library_assignments.toArray();

        await expect(mergeEntities(artistId, [albumId]))
            .rejects.toThrow('Cannot merge different entity kinds');
        await expect(mergeEntities(albumId, [artistId]))
            .rejects.toThrow('Cannot merge different entity kinds');

        expect(await appDatabase.local_library_entities.toArray()).toEqual(entitiesBefore);
        expect(await appDatabase.local_library_assignments.toArray()).toEqual(assignmentsBefore);
    });
});
