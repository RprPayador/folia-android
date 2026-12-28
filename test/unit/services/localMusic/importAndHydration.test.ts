import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createAndroidImportHooks,
    dropDeletedSongsFromPlaylists,
    getAudioDuration,
    isLostRootPickedAgain,
} from '@/services/localMusic/importAndHydration';
import { clearLostRoot, markRootLost } from '@/services/localMusic/handleAndCover';
import {
    EMBEDDED_METADATA_VERSION,
    LocalFolderAccessLostError,
    LocalFolderUnavailableError,
} from '@/services/localMusic/pathAndSnapshot';
import { getDirHandles, getLocalSongs } from '@/services/db';
import { removeDeletedLocalSongsFromFoliaPlaylists } from '@/services/foliaPlaylist/foliaPlaylistService';
import { createSafeObjectUrl } from '@/utils/blobGuards';
import { repairFlacMetadata } from '@/utils/flacMetadataRepair';
import { asDirHandle, createLocalSong, FakeDirectoryHandle, FakeFileHandle } from './fixtures';

// Direct isolated unit tests for localMusic/importAndHydration playlist cleanup, duration fallback, Android hooks, and lost root matching.

vi.mock('@/services/db', () => ({
    deleteLocalSongs: vi.fn(),
    getDirHandles: vi.fn(),
    getLocalLibrarySnapshot: vi.fn(),
    getLocalSongs: vi.fn(),
    saveDirHandles: vi.fn(),
    saveLocalLibrarySnapshot: vi.fn(),
    saveLocalSongs: vi.fn(),
}));

vi.mock('@/services/foliaPlaylist/foliaPlaylistService', () => ({
    removeDeletedLocalSongsFromFoliaPlaylists: vi.fn(),
}));

vi.mock('@/utils/flacMetadataRepair', () => ({
    repairFlacMetadata: vi.fn(),
}));

vi.mock('@/utils/blobGuards', () => ({
    createSafeObjectUrl: vi.fn(),
}));

const mockedGetDirHandles = vi.mocked(getDirHandles);
const mockedGetLocalSongs = vi.mocked(getLocalSongs);
const mockedRemoveDeletedFromPlaylists = vi.mocked(removeDeletedLocalSongsFromFoliaPlaylists);
const mockedRepairFlacMetadata = vi.mocked(repairFlacMetadata);
const mockedCreateSafeObjectUrl = vi.mocked(createSafeObjectUrl);

interface FakeAudioController {
    duration: number;
    src: string;
    listeners: Map<string, Array<() => void>>;
    emit: (event: string) => void;
}

const installFakeAudio = (onCreate: (controller: FakeAudioController) => void) => {
    class FakeAudio {
        duration = 0;
        private internalSrc = '';
        private readonly listeners = new Map<string, Array<() => void>>();

        addEventListener(event: string, listener: () => void): void {
            const list = this.listeners.get(event) ?? [];
            list.push(listener);
            this.listeners.set(event, list);
        }

        get src(): string {
            return this.internalSrc;
        }

        set src(value: string) {
            this.internalSrc = value;
            const controller: FakeAudioController = {
                duration: this.duration,
                src: value,
                listeners: this.listeners,
                emit: (event: string) => {
                    this.duration = controller.duration;
                    (this.listeners.get(event) ?? []).forEach(fn => fn());
                },
            };
            onCreate(controller);
        }
    }

    vi.stubGlobal('Audio', FakeAudio);
};

describe('localMusic/importAndHydration', () => {
    beforeEach(() => {
        mockedGetDirHandles.mockReset();
        mockedGetLocalSongs.mockReset();
        mockedRemoveDeletedFromPlaylists.mockReset();
        mockedRepairFlacMetadata.mockReset();
        mockedCreateSafeObjectUrl.mockReset();
    });

    afterEach(() => {
        clearLostRoot('LostAlbum');
        clearLostRoot('AliveAlbum');
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    describe('dropDeletedSongsFromPlaylists', () => {
        it('logs a warning and resolves cleanly when playlist cleanup throws', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const failure = new Error('playlist db locked');
            mockedRemoveDeletedFromPlaylists.mockRejectedValueOnce(failure);

            await expect(dropDeletedSongsFromPlaylists(['song-1', 'song-2'])).resolves.toBeUndefined();
            expect(mockedRemoveDeletedFromPlaylists).toHaveBeenCalledWith(['song-1', 'song-2']);
            expect(warnSpy).toHaveBeenCalledWith('[LocalMusic] Could not remove deleted songs from playlists', failure);
        });
    });

    describe('getAudioDuration', () => {
        it('repairs FLAC metadata, returns milliseconds on loadedmetadata, and revokes the object URL', async () => {
            const file = new File(['flac-data'], 'track.flac', { type: 'audio/flac' });
            const repaired = new Blob(['repaired-flac'], { type: 'audio/flac' });
            mockedRepairFlacMetadata.mockResolvedValueOnce(repaired);
            mockedCreateSafeObjectUrl.mockReturnValueOnce('blob:repaired-1');
            const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

            installFakeAudio((audio) => {
                audio.duration = 123.456;
                audio.emit('loadedmetadata');
            });

            const durationMs = await getAudioDuration(file);

            expect(mockedRepairFlacMetadata).toHaveBeenCalledWith(file, true);
            expect(mockedCreateSafeObjectUrl).toHaveBeenCalledWith(repaired);
            expect(durationMs).toBeCloseTo(123456, 3);
            expect(revokeSpy).toHaveBeenCalledWith('blob:repaired-1');
        });

        it('returns 0 and revokes the object URL when audio loading emits error', async () => {
            const file = new File(['bad-audio'], 'broken.flac', { type: 'audio/flac' });
            mockedRepairFlacMetadata.mockResolvedValueOnce(file);
            mockedCreateSafeObjectUrl.mockReturnValueOnce('blob:broken-1');
            const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

            installFakeAudio((audio) => {
                audio.emit('error');
            });

            await expect(getAudioDuration(file)).resolves.toBe(0);
            expect(revokeSpy).toHaveBeenCalledWith('blob:broken-1');
        });

        it('returns 0 immediately without revoking when createSafeObjectUrl returns null', async () => {
            const file = new File(['audio'], 'empty.flac', { type: 'audio/flac' });
            mockedRepairFlacMetadata.mockResolvedValueOnce(file);
            mockedCreateSafeObjectUrl.mockReturnValueOnce(null);
            const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
            installFakeAudio(() => {
                throw new Error('Audio src should not be assigned when object URL is null');
            });

            await expect(getAudioDuration(file)).resolves.toBe(0);
            expect(revokeSpy).not.toHaveBeenCalled();
        });
    });

    describe('createAndroidImportHooks', () => {
        it('wires embeddedMetadataVersion, filename parser, and error factories with cause forwarding', () => {
            const hooks = createAndroidImportHooks();

            expect(hooks.embeddedMetadataVersion).toBe(EMBEDDED_METADATA_VERSION);
            expect(hooks.extractMetadataFromFilename('Artist - Title.mp3')).toEqual({
                artist: 'Artist',
                title: 'Title',
            });

            const rootCause = new Error('SAF permission denied');
            const unavailableWithCause = hooks.createUnavailableError('MyMusic', 'unreadable', rootCause);
            expect(unavailableWithCause).toBeInstanceOf(LocalFolderUnavailableError);
            expect((unavailableWithCause as LocalFolderUnavailableError).rootFolderName).toBe('MyMusic');
            expect((unavailableWithCause as LocalFolderUnavailableError).reason).toBe('unreadable');
            expect(unavailableWithCause.cause).toBe(rootCause);

            const unavailableWithoutCause = hooks.createUnavailableError('MyMusic', 'empty');
            expect(unavailableWithoutCause).toBeInstanceOf(LocalFolderUnavailableError);
            expect((unavailableWithoutCause as LocalFolderUnavailableError).reason).toBe('empty');
            expect(unavailableWithoutCause.cause).toBeUndefined();

            const accessLost = hooks.createAccessLostError('MyMusic');
            expect(accessLost).toBeInstanceOf(LocalFolderAccessLostError);
            expect((accessLost as LocalFolderAccessLostError).rootFolderName).toBe('MyMusic');
        });
    });

    describe('isLostRootPickedAgain', () => {
        it('returns true only when the namesake root is lost and the picked directory holds every existing song', async () => {
            markRootLost('LostAlbum');
            mockedGetLocalSongs.mockResolvedValue([
                createLocalSong({ id: 's1', filePath: 'LostAlbum/Disc1/01.mp3' }),
                createLocalSong({ id: 's2', filePath: 'LostAlbum/02.flac' }),
            ]);
            mockedGetDirHandles.mockResolvedValue({
                LostAlbum: asDirHandle(new FakeDirectoryHandle('LostAlbum')),
            });

            const completeDir = new FakeDirectoryHandle('LostAlbum', [
                new FakeDirectoryHandle('Disc1', [
                    new FakeFileHandle('01.mp3'),
                ]),
                new FakeFileHandle('02.flac'),
            ]);

            await expect(isLostRootPickedAgain(asDirHandle(completeDir))).resolves.toBe(true);
        });

        it('returns false when any existing song is missing from the picked directory', async () => {
            vi.spyOn(console, 'log').mockImplementation(() => {});
            mockedGetLocalSongs.mockResolvedValue([
                createLocalSong({ id: 's1', filePath: 'LostAlbum/01.mp3' }),
                createLocalSong({ id: 's2', filePath: 'LostAlbum/02.mp3' }),
            ]);
            // No saved handle means the root is lost.
            mockedGetDirHandles.mockResolvedValue({});

            const partialDir = new FakeDirectoryHandle('LostAlbum', [
                new FakeFileHandle('01.mp3'),
            ]);

            await expect(isLostRootPickedAgain(asDirHandle(partialDir))).resolves.toBe(false);
        });

        it('returns false when the saved root is still alive or has no existing songs', async () => {
            mockedGetLocalSongs.mockResolvedValue([
                createLocalSong({ id: 'a1', filePath: 'AliveAlbum/01.mp3' }),
            ]);
            mockedGetDirHandles.mockResolvedValue({
                AliveAlbum: asDirHandle(new FakeDirectoryHandle('AliveAlbum')),
            });

            const dir = new FakeDirectoryHandle('AliveAlbum', [
                new FakeFileHandle('01.mp3'),
            ]);

            await expect(isLostRootPickedAgain(asDirHandle(dir))).resolves.toBe(false);

            mockedGetLocalSongs.mockResolvedValueOnce([]);
            await expect(isLostRootPickedAgain(asDirHandle(dir))).resolves.toBe(false);
        });
    });
});
