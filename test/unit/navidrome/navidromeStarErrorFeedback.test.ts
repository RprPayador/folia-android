// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import type { NavidromeConfig } from '@/types/navidrome';

// test/unit/navidrome/navidromeStarErrorFeedback.test.ts
// Verifies structured NavidromeSubsonicError status messages when starring/unstarring fails
// in both useLibraryPlaybackController and AddToPlaylistHost.

const mockI18n = vi.hoisted(() => ({
    t: (key: string, values?: Record<string, string | number>) => (
        values ? `${key}:${JSON.stringify(values)}` : key
    ),
}));

vi.mock('react-i18next', async (importOriginal) => ({
    ...(await importOriginal() as Record<string, unknown>),
    useTranslation: () => ({ t: mockI18n.t }),
}));

vi.mock('@/services/db', () => ({
    getFromCache: async () => null,
    saveToCache: async () => {},
    removeFromCache: async () => {},
    getLocalSongs: async () => [],
    saveLocalSongs: async () => {},
    getSessionData: async () => ({}),
    clearSession: async () => {},
    getCacheEntriesByPrefix: async () => [],
    getFromCacheWithMigration: async () => null,
}));

import { useLibraryPlaybackController } from '@/components/app/playback/start/useLibraryPlaybackController';
import AddToPlaylistHost from '@/components/app/AddToPlaylistHost';
import {
    navidromeApi,
    NavidromeSubsonicError,
    saveNavidromeConfig,
} from '@/services/navidromeService';
import { useAddToPlaylistStore } from '@/stores/useAddToPlaylistStore';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useStatusMessageStore } from '@/stores/useStatusMessageStore';

const config: NavidromeConfig = {
    serverUrl: 'https://navidrome.test',
    username: 'folio',
    passwordHash: 'secret',
};

const navidromeSong = (id: string): SongResult => ({
    id: `navidrome_${id}`,
    name: `Song ${id}`,
    artists: [{ id: 0, name: 'Artist' }],
    album: { id: 0, name: 'Album' },
    durationMs: 180000,
    isNavidrome: true,
    navidromeData: {
        id,
        title: `Song ${id}`,
        artist: 'Artist',
        album: 'Album',
        duration: 180,
    },
    sourceRef: { kind: 'navidrome', mediaId: id },
} as unknown as SongResult);

const flush = async () => {
    for (let i = 0; i < 12; i += 1) {
        await Promise.resolve();
    }
};

let root: Root | null = null;

describe('Navidrome star error feedback', () => {
    beforeEach(() => {
        (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        localStorage.clear();
        saveNavidromeConfig(config);
        useLibraryStore.setState({ starredNavidromeSongIds: new Set<string>() });
        useStatusMessageStore.setState({ message: null });
        useAddToPlaylistStore.getState().close();
    });

    afterEach(() => {
        act(() => root?.unmount());
        root = null;
        localStorage.clear();
        vi.restoreAllMocks();
    });

    it('rolls back heart and reports localized auth/network errors in useLibraryPlaybackController', async () => {
        const song = navidromeSong('s-auth');
        usePlaybackStore.setState({ currentSong: song } as never);
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        let handleLike: () => Promise<void> = async () => {};
        const Probe = () => {
            const anyRef = useRef<unknown>(null);
            const controller = useLibraryPlaybackController({
                setLyrics: () => {},
                setIsLyricsLoading: () => {},
                navigateToPlaybackView: () => {},
                persistLastPlaybackCache: async () => {},
                restoreCachedThemeForSong: async () => {},
                interruptStagePlaybackForMainTransition: () => null,
                blobUrlRef: anyRef,
                shouldAutoPlayRef: anyRef,
                currentOnlineAudioUrlFetchedAtRef: anyRef,
            } as never) as { handleLike: () => Promise<void> };
            handleLike = controller.handleLike;
            return null;
        };

        const host = document.createElement('div');
        await act(async () => {
            root = createRoot(host);
            root.render(createElement(Probe));
        });

        const starSpy = vi.spyOn(navidromeApi, 'starOrThrow').mockRejectedValueOnce(
            new NavidromeSubsonicError({
                kind: 'auth',
                subsonicCode: 40,
                message: 'Wrong username or password',
                endpoint: 'star',
            }),
        );

        await act(async () => {
            await handleLike();
            await flush();
        });

        expect(starSpy).toHaveBeenCalledWith(config, 's-auth');
        expect(useLibraryStore.getState().starredNavidromeSongIds.has('s-auth')).toBe(false);
        expect(useStatusMessageStore.getState().message).toMatchObject({
            type: 'error',
            text: 'navidrome.errorAuthInvalidCredentials',
        });

        // Unstar failure with network error
        await act(async () => {
            useLibraryStore.setState({ starredNavidromeSongIds: new Set(['s-auth']) });
        });
        const unstarSpy = vi.spyOn(navidromeApi, 'unstarOrThrow').mockRejectedValueOnce(
            new NavidromeSubsonicError({
                kind: 'network',
                message: 'Failed to fetch',
                endpoint: 'unstar',
            }),
        );

        await act(async () => {
            await handleLike();
            await flush();
        });

        expect(unstarSpy).toHaveBeenCalledWith(config, 's-auth');
        expect(useLibraryStore.getState().starredNavidromeSongIds.has('s-auth')).toBe(true);
        expect(useStatusMessageStore.getState().message).toMatchObject({
            type: 'error',
            text: 'navidrome.errorNetwork',
        });
    });

    it('reports localized NavidromeSubsonicError when starring fails in AddToPlaylistHost', async () => {
        const song = navidromeSong('s-batch');
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(navidromeApi, 'getPlaylists').mockResolvedValue([]);
        vi.spyOn(navidromeApi, 'starOrThrow').mockRejectedValueOnce(
            new NavidromeSubsonicError({
                kind: 'network',
                message: 'Failed to fetch',
                endpoint: 'star',
            }),
        );

        useAddToPlaylistStore.getState().open([song]);

        const host = document.createElement('div');
        document.body.appendChild(host);
        try {
            await act(async () => {
                root = createRoot(host);
                root.render(createElement(AddToPlaylistHost, {
                    isDaylight: false,
                    onAddSongsToOnlinePlaylist: async () => {},
                    onCreateOnlinePlaylistWithSongs: async () => {},
                    onAddSongsToNavidromePlaylist: async () => {},
                    onCreateNavidromePlaylistWithSongs: async () => {},
                    isFoliaSongLiked: () => false,
                }));
                await flush();
            });

            // Switch to the Navidrome source pane and click the liked ("star") row
            const sourcePaneButton = Array.from(document.body.querySelectorAll('button')).find(
                button => button.textContent?.includes('navidrome.title'),
            );
            expect(sourcePaneButton).toBeTruthy();
            await act(async () => {
                sourcePaneButton?.click();
                await flush();
            });

            const likedRowButton = Array.from(document.body.querySelectorAll('button')).find(
                button => button.textContent?.includes('localMusic.favoritePlaylist'),
            );
            expect(likedRowButton).toBeTruthy();
            await act(async () => {
                likedRowButton?.click();
                await flush();
            });

            expect(useStatusMessageStore.getState().message).toMatchObject({
                type: 'error',
                text: 'navidrome.errorNetwork',
            });
        } finally {
            host.remove();
        }
    });
});
