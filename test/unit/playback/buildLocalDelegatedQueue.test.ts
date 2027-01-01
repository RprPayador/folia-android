import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildLocalDelegatedQueue } from '@/components/app/playback/start/singleTrackPlaybackHelpers';
import { ANDROID_EXTERNAL_AUDIO_TREE_URI } from '@/platform/runtime';
import { clearExternalAudioRegistry, registerExternalAudioSongs } from '@/services/externalAudioRegistry';
import type { LocalSong, SongResult } from '@/types';
import { buildImportedMetadataSnapshot } from '@/utils/localSongMetadata';

// test/unit/playback/buildLocalDelegatedQueue.test.ts
// Covers functional edge cases and O(N + Q) complexity regression protection for buildLocalDelegatedQueue.

const createLocalSong = (id: string, title = id): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Music/${id}.flac`,
    duration: 200_000,
    fileSize: 2048,
    mimeType: 'audio/flac',
    addedAt: 1,
    title,
    titleOrigin: 'import',
    importedMetadata: buildImportedMetadataSnapshot({
        fileName: `${id}.flac`,
        fallbackTitle: title,
    }),
});

const createExternalSong = (suffix: string): LocalSong => ({
    ...createLocalSong(`android-external-audio:folia-external-audio://staged/${suffix}`, `External ${suffix}`),
    filePath: `folia-external-audio://staged/${suffix}`,
    androidTreeUri: ANDROID_EXTERNAL_AUDIO_TREE_URI,
    androidDocumentUri: `folia-external-audio://staged/${suffix}`,
    noAutoMatch: true,
});

const createUnifiedLocalTrack = (songId: string): SongResult => ({
    id: songId,
    name: songId,
    artists: [],
    album: { id: 'local-album', name: 'Local' },
    durationMs: 200_000,
    isLocal: true,
    localRef: { songId },
    sourceRef: { kind: 'local', mediaId: songId },
} as SongResult);

const createOnlineTrack = (id: string): SongResult => ({
    id,
    name: `Online ${id}`,
    artists: [],
    album: { id: 'online-album', name: 'Online' },
    durationMs: 180_000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
});

describe('buildLocalDelegatedQueue', () => {
    beforeEach(() => {
        clearExternalAudioRegistry();
    });

    afterEach(() => {
        clearExternalAudioRegistry();
    });

    it('returns an empty queue without scanning localSongs when queueContext is empty or has only online songs', () => {
        let idReads = 0;
        const localSong = createLocalSong('local-1');
        Object.defineProperty(localSong, 'id', {
            get() {
                idReads += 1;
                return 'local-1';
            },
            enumerable: true,
        });

        expect(buildLocalDelegatedQueue([], [localSong])).toEqual([]);
        expect(buildLocalDelegatedQueue([createOnlineTrack('online-1'), createOnlineTrack('online-2')], [localSong])).toEqual([]);
        expect(idReads).toBe(0);
    });

    it('preserves first-match semantics on duplicate localSong ids, keeps queue order, and falls back to external registry', () => {
        const first = createLocalSong('dup-id', 'First Copy');
        const second = createLocalSong('dup-id', 'Second Copy');
        const external = createExternalSong('ext-1');
        registerExternalAudioSongs([external]);

        const queueContext: SongResult[] = [
            createOnlineTrack('online-1'),
            createUnifiedLocalTrack(external.id),
            createUnifiedLocalTrack('missing-id'),
            createUnifiedLocalTrack('dup-id'),
        ];

        const resolved = buildLocalDelegatedQueue(queueContext, [first, second]);
        expect(resolved).toEqual([external, first]);

        const externalOnly = buildLocalDelegatedQueue([createUnifiedLocalTrack(external.id)], []);
        expect(externalOnly).toEqual([external]);
    });

    it('resolves a Q=N=5,000 queue in linear O(N + Q) id reads instead of quadratic O(Q * N)', () => {
        const size = 5_000;
        let idReads = 0;

        const localSongs: LocalSong[] = Array.from({ length: size }, (_, index) => {
            const rawId = `local-${index}`;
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

        const queueContext: SongResult[] = Array.from({ length: size }, (_, index) => (
            createUnifiedLocalTrack(`local-${size - 1 - index}`)
        ));

        const start = performance.now();
        const delegated = buildLocalDelegatedQueue(queueContext, localSongs);
        const elapsedMs = performance.now() - start;

        expect(delegated).toHaveLength(size);
        expect(delegated[0].id).toBe(`local-${size - 1}`);
        expect(delegated[size - 1].id).toBe('local-0');
        // Linear index build reads each localSong.id once; O(Q * N) localSongs.find would perform ~12,500,000 reads.
        expect(idReads).toBe(size + 2);
        expect(elapsedMs).toBeLessThan(200);
    });
});
