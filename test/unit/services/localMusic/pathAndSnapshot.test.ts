import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    collectImportDiffPlan,
    EMBEDDED_METADATA_VERSION,
    extractMetadataFromFilename,
    relativePathInRoot,
    resolveLocalSongRootFolderName,
} from '@/services/localMusic/pathAndSnapshot';
import { DEFAULT_LOCAL_LYRIC_FORMAT_ORDER, type LocalLyricFileFormat } from '@/utils/lyrics/localLyricFormatOrder';
import {
    asDirHandle,
    createLocalSong,
    FakeDirectoryHandle,
    FakeFileHandle,
    UnreadableDirectoryHandle,
} from './fixtures';

// Direct isolated unit tests for localMusic/pathAndSnapshot incremental diff planning and path helpers.

describe('localMusic/pathAndSnapshot', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('collectImportDiffPlan', () => {
        it('rebuilds all audio tracks sharing a base path when their shared sidecar lyric changes', async () => {
            const initialDir = new FakeDirectoryHandle('Music', [
                new FakeFileHandle('Track.mp3', { content: 'mp3-v1', lastModified: 1000 }),
                new FakeFileHandle('Track.flac', { content: 'flac-v1', lastModified: 1000, type: 'audio/flac' }),
                new FakeFileHandle('Other.mp3', { content: 'other-v1', lastModified: 1000 }),
                new FakeFileHandle('Track.lrc', { content: '[00:01.00]v1', lastModified: 1000, type: 'text/plain' }),
            ]);

            const initialPlan = await collectImportDiffPlan(
                'Music',
                asDirHandle(initialDir),
                [],
                null,
                [...DEFAULT_LOCAL_LYRIC_FORMAT_ORDER],
            );

            const existingSongs = [
                createLocalSong({ id: 'song-mp3', filePath: 'Music/Track.mp3' }),
                createLocalSong({ id: 'song-flac', filePath: 'Music/Track.flac' }),
                createLocalSong({ id: 'song-other', filePath: 'Music/Other.mp3' }),
            ];

            const updatedDir = new FakeDirectoryHandle('Music', [
                new FakeFileHandle('Track.mp3', { content: 'mp3-v1', lastModified: 1000 }),
                new FakeFileHandle('Track.flac', { content: 'flac-v1', lastModified: 1000, type: 'audio/flac' }),
                new FakeFileHandle('Other.mp3', { content: 'other-v1', lastModified: 1000 }),
                new FakeFileHandle('Track.lrc', { content: '[00:01.00]v2-updated', lastModified: 2000, type: 'text/plain' }),
            ]);

            const reusedHandles: string[] = [];
            const diffPlan = await collectImportDiffPlan(
                'Music',
                asDirHandle(updatedDir),
                existingSongs,
                initialPlan.snapshot,
                [...DEFAULT_LOCAL_LYRIC_FORMAT_ORDER],
                (songId) => reusedHandles.push(songId),
            );

            expect(diffPlan.changedEntries.map(entry => entry.relativePath)).toEqual([
                'Music/Track.flac',
                'Music/Track.mp3',
            ]);
            expect(diffPlan.changedEntries.every(entry => entry.sidecarLyricFilesChanged === true)).toBe(true);
            expect(diffPlan.reusedSongs.map(song => song.id)).toEqual(['song-other']);
            expect(reusedHandles).toEqual(['song-other']);
            expect(diffPlan.removedSongs).toEqual([]);
        });

        it('rebuilds every track in a folder when its folder cover file is deleted', async () => {
            const initialDir = new FakeDirectoryHandle('Music', [
                new FakeDirectoryHandle('AlbumA', [
                    new FakeFileHandle('cover.jpg', { content: 'img-bytes', lastModified: 1000, type: 'image/jpeg' }),
                    new FakeFileHandle('01.mp3', { content: 'a1', lastModified: 1000 }),
                    new FakeFileHandle('02.mp3', { content: 'a2', lastModified: 1000 }),
                ]),
                new FakeDirectoryHandle('AlbumB', [
                    new FakeFileHandle('03.mp3', { content: 'b1', lastModified: 1000 }),
                ]),
            ]);

            const initialPlan = await collectImportDiffPlan(
                'Music',
                asDirHandle(initialDir),
                [],
                null,
                [...DEFAULT_LOCAL_LYRIC_FORMAT_ORDER],
            );

            const existingSongs = [
                createLocalSong({ id: 'a1', filePath: 'Music/AlbumA/01.mp3' }),
                createLocalSong({ id: 'a2', filePath: 'Music/AlbumA/02.mp3' }),
                createLocalSong({ id: 'b1', filePath: 'Music/AlbumB/03.mp3' }),
            ];

            const coverDeletedDir = new FakeDirectoryHandle('Music', [
                new FakeDirectoryHandle('AlbumA', [
                    new FakeFileHandle('01.mp3', { content: 'a1', lastModified: 1000 }),
                    new FakeFileHandle('02.mp3', { content: 'a2', lastModified: 1000 }),
                ]),
                new FakeDirectoryHandle('AlbumB', [
                    new FakeFileHandle('03.mp3', { content: 'b1', lastModified: 1000 }),
                ]),
            ]);

            const diffPlan = await collectImportDiffPlan(
                'Music',
                asDirHandle(coverDeletedDir),
                existingSongs,
                initialPlan.snapshot,
                [...DEFAULT_LOCAL_LYRIC_FORMAT_ORDER],
            );

            expect(diffPlan.changedEntries.map(entry => entry.relativePath)).toEqual([
                'Music/AlbumA/01.mp3',
                'Music/AlbumA/02.mp3',
            ]);
            expect(diffPlan.reusedSongs.map(song => song.id)).toEqual(['b1']);
            expect(diffPlan.removedSongs).toEqual([]);
        });

        it('keeps existing songs in an unreadable subdirectory inside reusedSongs and skips reconciliation', async () => {
            vi.spyOn(console, 'warn').mockImplementation(() => {});

            const initialDir = new FakeDirectoryHandle('Music', [
                new FakeDirectoryHandle('Healthy', [
                    new FakeFileHandle('Keep.mp3', { content: 'keep', lastModified: 1000 }),
                ]),
                new FakeDirectoryHandle('BrokenSub', [
                    new FakeFileHandle('Partial.mp3', { content: 'partial', lastModified: 1000 }),
                    new FakeFileHandle('Unseen.mp3', { content: 'unseen', lastModified: 1000 }),
                ]),
            ]);

            const initialPlan = await collectImportDiffPlan(
                'Music',
                asDirHandle(initialDir),
                [],
                null,
                [...DEFAULT_LOCAL_LYRIC_FORMAT_ORDER],
            );

            const keepSong = createLocalSong({ id: 'keep', filePath: 'Music/Healthy/Keep.mp3' });
            const partialSong = createLocalSong({
                id: 'partial',
                filePath: 'Music/BrokenSub/Partial.mp3',
                // Outdated metadata version would normally force rebuild, but unreadable subtree must skip reconciliation.
                embeddedMetadataVersion: EMBEDDED_METADATA_VERSION - 1,
            });
            const unseenSong = createLocalSong({ id: 'unseen', filePath: 'Music/BrokenSub/Unseen.mp3' });

            const unreadableDir = new FakeDirectoryHandle('Music', [
                new FakeDirectoryHandle('Healthy', [
                    new FakeFileHandle('Keep.mp3', { content: 'keep', lastModified: 1000 }),
                ]),
                new UnreadableDirectoryHandle('BrokenSub', {
                    // Simulate failing halfway through iteration after yielding Partial.mp3.
                    partialEntries: [new FakeFileHandle('Partial.mp3', { content: 'partial-changed', lastModified: 2000 })],
                }),
            ]);

            const reusedCallback = vi.fn();
            const diffPlan = await collectImportDiffPlan(
                'Music',
                asDirHandle(unreadableDir),
                [keepSong, partialSong, unseenSong],
                initialPlan.snapshot,
                [...DEFAULT_LOCAL_LYRIC_FORMAT_ORDER],
                reusedCallback,
            );

            expect(diffPlan.removedSongs).toEqual([]);
            expect(diffPlan.changedEntries).toEqual([]);
            expect(diffPlan.reusedSongs.map(song => song.id)).toEqual(['partial', 'unseen', 'keep']);
            // Only the readable healthy song receives a fresh handle callback; unreadable songs are kept untouched.
            expect(reusedCallback).toHaveBeenCalledTimes(1);
            expect(reusedCallback).toHaveBeenCalledWith('keep', expect.anything());
        });

        it('marks tracks for rebuild on lyric format order change, outdated metadata version, and cover migration flag', async () => {
            const dir = new FakeDirectoryHandle('Music', [
                new FakeFileHandle('LyricOrder.mp3', { content: 'a', lastModified: 1000 }),
                new FakeFileHandle('LyricOrder.lrc', { content: '[00:01.00]lrc', lastModified: 1000, type: 'text/plain' }),
                new FakeFileHandle('LyricOrder.ttml', { content: '<tt></tt>', lastModified: 1000, type: 'application/xml' }),
                new FakeFileHandle('OldMeta.mp3', { content: 'b', lastModified: 1000 }),
                new FakeFileHandle('MigrateCover.mp3', { content: 'c', lastModified: 1000 }),
                new FakeFileHandle('Clean.mp3', { content: 'd', lastModified: 1000 }),
            ]);

            const initialOrder: LocalLyricFileFormat[] = ['lrc', 'ttml', 'vtt', 'qrc', 'yrc', 'krc'];
            const nextOrder: LocalLyricFileFormat[] = ['ttml', 'lrc', 'vtt', 'qrc', 'yrc', 'krc'];

            const initialPlan = await collectImportDiffPlan(
                'Music',
                asDirHandle(dir),
                [],
                null,
                initialOrder,
            );

            const existingSongs = [
                createLocalSong({ id: 'order', filePath: 'Music/LyricOrder.mp3' }),
                createLocalSong({
                    id: 'old-meta',
                    filePath: 'Music/OldMeta.mp3',
                    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION - 1,
                }),
                createLocalSong({
                    id: 'migrate-cover',
                    filePath: 'Music/MigrateCover.mp3',
                    localCoverNeedsAssetMigration: true,
                }),
                createLocalSong({ id: 'clean', filePath: 'Music/Clean.mp3' }),
            ];

            const diffPlan = await collectImportDiffPlan(
                'Music',
                asDirHandle(dir),
                existingSongs,
                initialPlan.snapshot,
                nextOrder,
            );

            expect(diffPlan.changedEntries.map(entry => entry.relativePath)).toEqual([
                'Music/LyricOrder.mp3',
                'Music/MigrateCover.mp3',
                'Music/OldMeta.mp3',
            ]);
            // Format order change alone does not mark sidecar files as changed on disk.
            const lyricOrderEntry = diffPlan.changedEntries.find(entry => entry.relativePath === 'Music/LyricOrder.mp3');
            expect(lyricOrderEntry?.sidecarLyricFilesChanged).toBe(false);
            expect(diffPlan.reusedSongs.map(song => song.id)).toEqual(['clean']);
            expect(diffPlan.removedSongs).toEqual([]);
        });
    });

    describe('path and filename helpers', () => {
        it('resolves root folder names respecting preferFolderName and trim options', () => {
            expect(resolveLocalSongRootFolderName({ filePath: 'RootA/Sub/Song.mp3', folderName: 'RootB/Sub' })).toBe('RootA');
            expect(resolveLocalSongRootFolderName(
                { filePath: 'RootA/Sub/Song.mp3', folderName: ' RootB /Sub' },
                { preferFolderName: true, trim: true },
            )).toBe('RootB');
            expect(resolveLocalSongRootFolderName({ filePath: '', folderName: '' })).toBeNull();
        });

        it('computes relative paths within a root and parses artist/title from filenames', () => {
            expect(relativePathInRoot({ filePath: 'Music/Album/01.mp3' }, 'Music')).toBe('Album/01.mp3');
            expect(relativePathInRoot({ filePath: 'Other/01.mp3' }, 'Music')).toBe('Other/01.mp3');
            expect(extractMetadataFromFilename('01. Artist Name - Song Title.flac')).toEqual({
                artist: 'Artist Name',
                title: 'Song Title',
            });
            expect(extractMetadataFromFilename('TrackTitle.mp3')).toEqual({
                title: 'TrackTitle',
            });
        });
    });
});
