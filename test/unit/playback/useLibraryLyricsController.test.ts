// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/playback/useLibraryLyricsController.test.ts
// Lightweight unit tests for useLibraryLyricsController: dialog lifecycle, source switching, and auto-match.

const mocks = vi.hoisted(() => ({
    getLocalSongs: vi.fn(),
    removeFromCache: vi.fn(),
    saveLocalSong: vi.fn(),
    saveToCache: vi.fn(),
    applyMatchedMetadata: vi.fn(),
    getLocalLibraryCatalogSnapshot: vi.fn(),
    resolveLocalSongMetadata: vi.fn(),
    resolveLocalSongLyrics: vi.fn(),
    autoMatchBestLyric: vi.fn(),
    loadOnlineLyricsState: vi.fn(),
    saveOnlineLyricsState: vi.fn(),
    readCachedPlaybackLyrics: vi.fn(),
    getLyrics: vi.fn(),
    getAlternateArtistName: vi.fn(),
    getLyricSearchAlias: vi.fn(),
    supplyLyricsAfterEmptyLoad: vi.fn(),
}));

vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: () => {} },
    useTranslation: () => ({
        t: (key: string) => key,
    }),
}));

vi.mock('@/services/db', () => ({
    getLocalSongs: mocks.getLocalSongs,
    removeFromCache: mocks.removeFromCache,
    saveLocalSong: mocks.saveLocalSong,
    saveToCache: mocks.saveToCache,
}));

vi.mock('@/services/localLibraryCatalogService', () => ({
    applyMatchedMetadata: mocks.applyMatchedMetadata,
}));

vi.mock('@/services/localLibraryEntityRepository', () => ({
    getLocalLibraryCatalogSnapshot: mocks.getLocalLibraryCatalogSnapshot,
}));

vi.mock('@/services/playbackAdapters', () => ({
    resolveLocalSongMetadata: mocks.resolveLocalSongMetadata,
}));

vi.mock('@/utils/lyrics/localSongLyrics', () => ({
    resolveLocalSongLyrics: mocks.resolveLocalSongLyrics,
}));

vi.mock('@/utils/lyrics/autoMatchBestLyric', () => ({
    autoMatchBestLyric: mocks.autoMatchBestLyric,
}));

vi.mock('@/utils/onlineLyricsState', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        loadOnlineLyricsState: mocks.loadOnlineLyricsState,
        saveOnlineLyricsState: mocks.saveOnlineLyricsState,
    };
});

vi.mock('@/services/onlineMusic/cachedPlaybackLyrics', () => ({
    readCachedPlaybackLyrics: mocks.readCachedPlaybackLyrics,
}));

vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        getLyrics: mocks.getLyrics,
        getAlternateArtistName: mocks.getAlternateArtistName,
        getLyricSearchAlias: mocks.getLyricSearchAlias,
    },
}));

vi.mock('@/components/app/playback/createLyricsSetter', () => ({
    supplyLyricsAfterEmptyLoad: mocks.supplyLyricsAfterEmptyLoad,
}));

import { makeSongCurrent } from '@/components/app/playback/currentSong';
import { useLibraryLyricsController } from '@/components/app/playback/start/useLibraryLyricsController';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useStatusMessageStore } from '@/stores/useStatusMessageStore';
import type { LocalSong, LyricData, SongResult } from '@/types';

type HookApi = ReturnType<typeof useLibraryLyricsController>;

const sampleLyrics: LyricData = {
    lines: [{ words: [], startTime: 0, endTime: 2, fullText: 'Hello world' }],
    hasWordTiming: false,
} as LyricData;

const makeOnlineSong = (id: number): SongResult => ({
    id,
    name: `Song ${id}`,
    duration: 200_000,
    artists: [{ id: 1, name: 'Artist' }],
    album: { id: 1, name: 'Album', picUrl: '' },
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: String(id) },
} as unknown as SongResult);

const makeLocalSongRecord = (id: string): LocalSong => ({
    id,
    fileName: `${id}.mp3`,
    filePath: `Music/${id}.mp3`,
    title: `Local ${id}`,
    titleOrigin: 'import',
    importedMetadata: { title: `Local ${id}`, titleSource: 'filename', artistNames: ['Artist'] },
    duration: 200,
    fileSize: 2048,
    fileLastModified: 1000,
    mimeType: 'audio/mpeg',
    addedAt: 1000,
    folderName: 'Music',
    markedPureMusic: true,
} as LocalSong);

const makeLocalPlaybackSong = (id: string): SongResult => ({
    id,
    name: `Local ${id}`,
    isLocal: true,
    localRef: { songId: id },
    artists: [{ id: 0, name: 'Artist' }],
    album: { id: 0, name: 'Album', picUrl: '' },
} as unknown as SongResult);

describe('useLibraryLyricsController', () => {
    let container: HTMLDivElement;
    let root: Root;
    let api!: HookApi;
    const setLyrics = vi.fn();
    const persistLastPlaybackCache = vi.fn<() => Promise<void>>();
    const loadLocalSongs = vi.fn<() => Promise<void>>();
    const onRefreshLocalSongs = vi.fn<() => Promise<void>>();
    const onPlayLocalSong = vi.fn<() => Promise<void>>();
    const onPlayNavidromeSong = vi.fn<() => Promise<void>>();

    const mountHook = (overrides?: Partial<Parameters<typeof useLibraryLyricsController>[0]>) => {
        const Probe: React.FC = () => {
            api = useLibraryLyricsController({
                localSongs: [],
                setLyrics,
                persistLastPlaybackCache,
                resolveLocalSongRecord: () => undefined,
                resolveLatestLocalSongRecord: async () => undefined,
                loadLocalSongs,
                onRefreshLocalSongs,
                onPlayLocalSong,
                onPlayNavidromeSong,
                ...overrides,
            });
            return null;
        };
        act(() => {
            root.render(React.createElement(Probe));
        });
    };

    beforeEach(() => {
        (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        vi.clearAllMocks();
        persistLastPlaybackCache.mockResolvedValue(undefined);
        loadLocalSongs.mockResolvedValue(undefined);
        onRefreshLocalSongs.mockResolvedValue(undefined);
        onPlayLocalSong.mockResolvedValue(undefined);
        onPlayNavidromeSong.mockResolvedValue(undefined);
        mocks.saveLocalSong.mockResolvedValue(undefined);
        mocks.saveToCache.mockResolvedValue(undefined);
        mocks.removeFromCache.mockResolvedValue(undefined);
        mocks.applyMatchedMetadata.mockResolvedValue(undefined);
        mocks.getLocalLibraryCatalogSnapshot.mockResolvedValue({ entities: [], assignments: [] });
        mocks.resolveLocalSongMetadata.mockReturnValue({ artists: [{ name: 'Artist' }], album: { name: 'Album' } });
        mocks.resolveLocalSongLyrics.mockResolvedValue({ lyrics: sampleLyrics, source: 'local' });
        mocks.loadOnlineLyricsState.mockResolvedValue(null);
        mocks.saveOnlineLyricsState.mockResolvedValue(undefined);
        mocks.readCachedPlaybackLyrics.mockResolvedValue(sampleLyrics);
        mocks.getLyrics.mockResolvedValue({ lyrics: sampleLyrics, isPureMusic: false });
        mocks.getAlternateArtistName.mockResolvedValue(null);
        mocks.getLyricSearchAlias.mockResolvedValue(null);

        makeSongCurrent(null);
        usePlaybackStore.setState({ lyrics: null, playQueue: [], activeLocalLyricsSource: null });
        useStatusMessageStore.setState({ message: null });

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
    });

    it('closes the lyric match dialog via effect when currentSong changes and stays closed if switched back', () => {
        const songA = makeOnlineSong(1);
        const songB = makeOnlineSong(2);
        usePlaybackStore.setState({ currentSong: songA });
        mountHook();

        expect(api.isLyricMatchOpen).toBe(false);
        act(() => {
            api.openLyricMatch();
        });
        expect(api.isLyricMatchOpen).toBe(true);

        // Switching to songB closes the window and the effect clears lyricMatchSongKey.
        act(() => {
            usePlaybackStore.setState({ currentSong: songB });
        });
        expect(api.isLyricMatchOpen).toBe(false);

        // Switching back to songA must keep it closed (proving the effect cleared the stale key).
        act(() => {
            usePlaybackStore.setState({ currentSong: songA });
        });
        expect(api.isLyricMatchOpen).toBe(false);
    });

    it('switches local lyrics source using static saveLocalSong and refreshes store state', async () => {
        const localRecord = makeLocalSongRecord('loc-1');
        const localSong = makeLocalPlaybackSong('loc-1');
        makeSongCurrent(localSong);
        mountHook({
            resolveLocalSongRecord: () => localRecord,
            resolveLatestLocalSongRecord: async () => localRecord,
        });

        await act(async () => {
            await api.handleChangeLyricsSource('local');
        });

        expect(mocks.saveLocalSong).toHaveBeenCalledWith(expect.objectContaining({
            id: 'loc-1',
            lyricsSource: 'local',
        }));
        expect(setLyrics).toHaveBeenCalledWith(sampleLyrics);
        expect(usePlaybackStore.getState().activeLocalLyricsSource).toBe('local');
        expect(loadLocalSongs).toHaveBeenCalled();
        expect(mocks.supplyLyricsAfterEmptyLoad).toHaveBeenCalled();
    });

    it('switches and clears online lyrics state cleanly', async () => {
        const onlineSong = makeOnlineSong(77);
        makeSongCurrent(onlineSong);
        mountHook();

        // Trying to switch to 'imported' without importedLyrics is a no-op.
        mocks.loadOnlineLyricsState.mockResolvedValueOnce(null);
        await api.handleChangeOnlineLyricsSource('imported');
        expect(mocks.saveOnlineLyricsState).not.toHaveBeenCalled();

        // Clearing removes the cache key and restores base lyrics.
        await act(async () => {
            await api.handleClearOnlineLyricsState();
        });
        expect(mocks.removeFromCache).toHaveBeenCalledTimes(1);
        expect(setLyrics).toHaveBeenCalledWith(sampleLyrics);
        expect(persistLastPlaybackCache).toHaveBeenCalled();
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'success',
            text: 'status.clearedManualLyrics',
        });
    });

    it('auto-matches best lyrics for local and online songs and clears pure-music mark', async () => {
        const localRecord = makeLocalSongRecord('loc-2');
        const localSong = makeLocalPlaybackSong('loc-2');
        usePlaybackStore.setState({ currentSong: localSong });
        mocks.autoMatchBestLyric.mockResolvedValueOnce({
            id: 'match-1',
            source: 'netease',
            lyrics: sampleLyrics,
        });
        mountHook({
            resolveLocalSongRecord: () => localRecord,
            resolveLatestLocalSongRecord: async () => localRecord,
        });

        let matchedLocal = false;
        await act(async () => {
            matchedLocal = await api.handleAutoMatchBestLyricForCurrentSong();
        });
        expect(matchedLocal).toBe(true);
        expect(mocks.applyMatchedMetadata).toHaveBeenCalledWith('loc-2', {}, expect.objectContaining({
            lyricsOnly: true,
            songPatch: expect.objectContaining({
                markedPureMusic: undefined,
                lyricsSource: 'online',
            }),
        }));
        expect(setLyrics).toHaveBeenCalledWith(sampleLyrics);

        const onlineSong = makeOnlineSong(88);
        act(() => {
            usePlaybackStore.setState({ currentSong: onlineSong });
        });
        mocks.autoMatchBestLyric.mockResolvedValueOnce({
            id: 'match-2',
            source: 'qq',
            lyrics: sampleLyrics,
        });

        let matchedOnline = false;
        await act(async () => {
            matchedOnline = await api.handleAutoMatchBestLyricForCurrentSong();
        });
        expect(matchedOnline).toBe(true);
        expect(mocks.saveOnlineLyricsState).toHaveBeenCalledWith(onlineSong, expect.objectContaining({
            lyricsSource: 'online',
            hasOnlineOverride: true,
            onlineOverrideLyrics: sampleLyrics,
            matchedLyricsSource: 'qq',
        }));
    });
});
