import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getLocalSongMock = vi.hoisted(() => vi.fn());
const loadLocalSongAudioMock = vi.hoisted(() => vi.fn());
const reloadAudioSrcMock = vi.hoisted(() => vi.fn());

vi.mock('@/services/db', () => ({
    getLocalSong: getLocalSongMock,
}));

vi.mock('@/components/app/playback/source/songAudioSource', () => ({
    loadLocalSongAudio: loadLocalSongAudioMock,
    loadNavidromeSongAudio: vi.fn(),
}));

vi.mock('@/stores/usePlaybackStore', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/stores/usePlaybackStore')>();
    return {
        ...actual,
        reloadAudioSrc: reloadAudioSrcMock,
    };
});

import { buildExternalAudioLocalSongs } from '@/hooks/android-bridge/externalIntentRouting';
import { ANDROID_EXTERNAL_AUDIO_TREE_URI } from '@/platform/runtime';
import { buildImportedMetadataSnapshot } from '@/utils/localSongMetadata';
import {
    clearExternalAudioRegistry,
    getExternalAudioRegistrySize,
    getExternalAudioSong,
    registerExternalAudioSongs,
    retainExternalAudioSongsForPlayback,
    updateExternalAudioSong,
} from '@/services/externalAudioRegistry';
import {
    isExternalAudioLocalSong,
    isExternalAudioPlaybackSong,
    isExternalAudioSongId,
} from '@/utils/appPlaybackGuards';
import { buildLocalDelegatedQueue } from '@/components/app/playback/start/singleTrackPlaybackHelpers';
import { createNonOnlineRecoveryController } from '@/components/app/playback/restore/createNonOnlineRecoveryController';
import { askForSong } from '@/components/app/playback/currentSong';
import type { LocalSong, SongResult } from '@/types';

// test/unit/playback/externalAudioSessionIsolation.test.ts

const makeExternalLocalSong = (suffix: string): LocalSong => ({
    id: `android-external-audio:folia-external-audio://staged/${suffix}`,
    fileName: `track-${suffix}.flac`,
    filePath: `folia-external-audio://staged/${suffix}`,
    androidTreeUri: ANDROID_EXTERNAL_AUDIO_TREE_URI,
    androidDocumentUri: `folia-external-audio://staged/${suffix}`,
    androidHasEmbeddedCover: true,
    duration: 210_000,
    fileSize: 4_096_000,
    mimeType: 'audio/flac',
    addedAt: 1_700_000_000_000,
    title: `Track ${suffix}`,
    titleOrigin: 'import',
    importedMetadata: buildImportedMetadataSnapshot({
        fileName: `track-${suffix}.flac`,
        fallbackTitle: `Track ${suffix}`,
    }),
    noAutoMatch: true,
});

const makeUnifiedLocalSong = (localSongId: string, name = 'Song'): SongResult => ({
    id: localSongId,
    name,
    artists: [],
    album: { id: 'local-album', name: 'Local' },
    durationMs: 210_000,
    isLocal: true,
    localRef: { songId: localSongId },
    sourceRef: { kind: 'local', mediaId: localSongId },
} as SongResult);

const makeOnlineSong = (id: string): SongResult => ({
    id,
    name: `Online ${id}`,
    artists: [],
    album: { id: 'online-album', name: 'Online' },
    durationMs: 180_000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
});

describe('external audio session registry and playback isolation', () => {
    beforeEach(() => {
        clearExternalAudioRegistry();
        vi.clearAllMocks();
    });

    afterEach(() => {
        clearExternalAudioRegistry();
    });

    it('identifies external audio songs across LocalSong, sourceRef, localRef, and legacy localData shapes', () => {
        const externalLocal = makeExternalLocalSong('one');
        const regularLocal: LocalSong = {
            ...externalLocal,
            id: 'local-library-1',
            androidTreeUri: 'content://com.android.externalstorage.documents/tree/primary%3AMusic',
        };

        expect(isExternalAudioSongId(externalLocal.id)).toBe(true);
        expect(isExternalAudioSongId(regularLocal.id)).toBe(false);
        expect(isExternalAudioLocalSong(externalLocal)).toBe(true);
        expect(isExternalAudioLocalSong(regularLocal)).toBe(false);

        expect(isExternalAudioPlaybackSong(makeUnifiedLocalSong(externalLocal.id))).toBe(true);
        expect(isExternalAudioPlaybackSong({
            ...makeOnlineSong('legacy'),
            localData: { id: externalLocal.id, androidTreeUri: ANDROID_EXTERNAL_AUDIO_TREE_URI },
        } as SongResult)).toBe(true);
        expect(isExternalAudioPlaybackSong(makeUnifiedLocalSong(regularLocal.id))).toBe(false);
        expect(isExternalAudioPlaybackSong(makeOnlineSong('n1'))).toBe(false);
    });

    it('registers ACTION_SEND_MULTIPLE batches, syncs embedded cover updates, and prunes unused entries on queue change', () => {
        const batch = buildExternalAudioLocalSongs({
            kind: 'audio',
            action: 'android.intent.action.SEND_MULTIPLE',
            audioItems: [
                { audioUri: 'folia-external-audio://staged/a1', displayName: 'One.mp3', mimeType: 'audio/mpeg' },
                { audioUri: 'folia-external-audio://staged/a2', displayName: 'Two.mp3', mimeType: 'audio/mpeg' },
                { audioUri: 'folia-external-audio://staged/a3', displayName: 'Three.mp3', mimeType: 'audio/mpeg' },
            ],
        });
        expect(batch).toHaveLength(3);

        registerExternalAudioSongs(batch);
        expect(getExternalAudioRegistrySize()).toBe(3);
        expect(getExternalAudioSong(batch[1].id)?.title).toBe('Two');

        // Updating embedded cover refreshes the registered entry in place.
        const withCover: LocalSong = {
            ...batch[1],
            localCoverAssetId: 'cover-asset-2',
            localCoverSource: 'embedded',
        };
        updateExternalAudioSong(withCover);
        expect(getExternalAudioSong(batch[1].id)?.localCoverAssetId).toBe('cover-asset-2');
        expect(getExternalAudioSong(batch[1].id)?.localCoverSource).toBe('embedded');

        // Unregistered external song updates do not leak into the registry.
        updateExternalAudioSong(makeExternalLocalSong('unregistered'));
        expect(getExternalAudioRegistrySize()).toBe(3);

        // Removing track 3 from the queue prunes only track 3.
        const q1 = makeUnifiedLocalSong(batch[0].id, 'One');
        const q2 = makeUnifiedLocalSong(batch[1].id, 'Two');
        retainExternalAudioSongsForPlayback(q1, [q1, q2]);
        expect(getExternalAudioRegistrySize()).toBe(2);
        expect(getExternalAudioSong(batch[2].id)).toBeNull();
        expect(getExternalAudioSong(batch[0].id)).not.toBeNull();
        expect(getExternalAudioSong(batch[1].id)).not.toBeNull();

        // Switching to a non-external queue releases all remaining entries.
        const online = makeOnlineSong('100');
        retainExternalAudioSongsForPlayback(online, [online]);
        expect(getExternalAudioRegistrySize()).toBe(0);
    });

    it('resolves multi-file external audio queues via buildLocalDelegatedQueue alongside library songs', () => {
        const ext1 = makeExternalLocalSong('q1');
        const ext2 = makeExternalLocalSong('q2');
        const ext3 = makeExternalLocalSong('q3');
        const libSong: LocalSong = {
            ...ext1,
            id: 'local-lib-1',
            androidTreeUri: 'content://tree/music',
            title: 'Library Track',
        };
        registerExternalAudioSongs([ext1, ext2, ext3]);

        const unifiedQueue: SongResult[] = [
            makeUnifiedLocalSong(ext1.id, 'Track q1'),
            makeUnifiedLocalSong(libSong.id, 'Library Track'),
            makeUnifiedLocalSong(ext2.id, 'Track q2'),
            makeUnifiedLocalSong(ext3.id, 'Track q3'),
        ];

        const delegated = buildLocalDelegatedQueue(unifiedQueue, [libSong]);
        expect(delegated.map(song => song.id)).toEqual([ext1.id, libSong.id, ext2.id, ext3.id]);
    });

    it('recovers external audio via createNonOnlineRecoveryController from memory registry when absent from IndexedDB', async () => {
        const extSong = makeExternalLocalSong('recover-1');
        registerExternalAudioSongs([extSong]);
        const unified = makeUnifiedLocalSong(extSong.id, extSong.title);
        askForSong(unified);

        getLocalSongMock.mockResolvedValueOnce(undefined);
        loadLocalSongAudioMock.mockResolvedValueOnce({
            blobUrl: 'http://localhost/__folia_local_media?kind=audio&token=1',
            localSong: extSong,
        });

        const audioRef = { current: { currentTime: 35 } as HTMLAudioElement | null };
        const blobUrlRef = { current: null as string | null };
        const shouldAutoPlayRef = { current: false };
        const pendingResumeTimeRef = { current: null as number | null };
        const currentOnlineAudioUrlFetchedAtRef = { current: null as number | null };

        const { recoverNonOnlinePlaybackSource } = createNonOnlineRecoveryController({
            audioRef,
            blobUrlRef,
            shouldAutoPlayRef,
            pendingResumeTimeRef,
            currentOnlineAudioUrlFetchedAtRef,
        });

        const result = await recoverNonOnlinePlaybackSource({
            song: unified,
            resumeAt: 35,
            autoplay: true,
        });

        expect(result).toEqual({ recovered: true });
        expect(loadLocalSongAudioMock).toHaveBeenCalledWith(extSong);
        expect(reloadAudioSrcMock).toHaveBeenCalledWith('http://localhost/__folia_local_media?kind=audio&token=1');
        expect(pendingResumeTimeRef.current).toBe(35);
        expect(shouldAutoPlayRef.current).toBe(true);
    });

    it('still falls back to the external audio registry if IndexedDB getLocalSong rejects during recovery', async () => {
        const extSong = makeExternalLocalSong('recover-db-err');
        registerExternalAudioSongs([extSong]);
        const unified = makeUnifiedLocalSong(extSong.id, extSong.title);
        askForSong(unified);

        getLocalSongMock.mockRejectedValueOnce(new Error('IndexedDB busy'));
        loadLocalSongAudioMock.mockResolvedValueOnce({
            blobUrl: 'http://localhost/__folia_local_media?kind=audio&token=2',
            localSong: extSong,
        });

        const { recoverNonOnlinePlaybackSource } = createNonOnlineRecoveryController({
            audioRef: { current: { currentTime: 12 } as HTMLAudioElement | null },
            blobUrlRef: { current: null },
            shouldAutoPlayRef: { current: false },
            pendingResumeTimeRef: { current: null },
            currentOnlineAudioUrlFetchedAtRef: { current: null },
        });

        const result = await recoverNonOnlinePlaybackSource({
            song: unified,
            resumeAt: 12,
            autoplay: true,
        });

        expect(result).toEqual({ recovered: true });
        expect(loadLocalSongAudioMock).toHaveBeenCalledWith(extSong);
    });

    it('returns local-not-found when an unregistered external audio song is not in IndexedDB or registry', async () => {
        const extSong = makeExternalLocalSong('missing');
        const unified = makeUnifiedLocalSong(extSong.id, extSong.title);
        askForSong(unified);
        getLocalSongMock.mockResolvedValueOnce(undefined);

        const { recoverNonOnlinePlaybackSource } = createNonOnlineRecoveryController({
            audioRef: { current: { currentTime: 0 } as HTMLAudioElement | null },
            blobUrlRef: { current: null },
            shouldAutoPlayRef: { current: false },
            pendingResumeTimeRef: { current: null },
            currentOnlineAudioUrlFetchedAtRef: { current: null },
        });

        const result = await recoverNonOnlinePlaybackSource({
            song: unified,
            autoplay: true,
        });

        expect(result).toEqual({
            recovered: false,
            reason: 'local-not-found',
            messageKey: 'status.localSongNotInLibrary',
        });
    });
});
