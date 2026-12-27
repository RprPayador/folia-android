// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong, SongResult } from '../../../src/types';
import type { FoliaPlaylist } from '../../../src/types/foliaPlaylist';
import type { ProviderCollection } from '../../../src/types/onlineMusic';

// Unit tests verifying AndroidCollectionDetail reactively updates local_all / local_album / local_artist
// and folia_playlist views without resetting sticky header state or flashing fullscreen loading.

const foliaServiceMocks = vi.hoisted(() => {
    const listeners = new Set<(change: { all?: boolean; playlistIds: string[] }) => void>();
    const playlists = new Map<string, FoliaPlaylist>();
    return {
        listeners,
        playlists,
        getFoliaPlaylist: vi.fn(async (id: string) => playlists.get(id) ?? null),
        getFoliaPlaylistSummaries: vi.fn(async () => []),
        getFoliaPlaylistEntryKeys: vi.fn(async () => []),
        subscribeFoliaPlaylists: vi.fn((listener: (change: { all?: boolean; playlistIds: string[] }) => void) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        }),
        emitChange: (change: { all?: boolean; playlistIds: string[] }) => {
            for (const listener of Array.from(listeners)) {
                listener(change);
            }
        },
    };
});

vi.mock('../../../src/services/foliaPlaylist/foliaPlaylistService', () => ({
    getFoliaPlaylist: foliaServiceMocks.getFoliaPlaylist,
    getFoliaPlaylistSummaries: foliaServiceMocks.getFoliaPlaylistSummaries,
    getFoliaPlaylistEntryKeys: foliaServiceMocks.getFoliaPlaylistEntryKeys,
    subscribeFoliaPlaylists: foliaServiceMocks.subscribeFoliaPlaylists,
}));

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal<typeof import('react-i18next')>();
    return {
        ...actual,
        useTranslation: () => ({ t: (key: string) => key }),
    };
});

import { AndroidCollectionDetail } from '../../../src/components/android/AndroidCollectionDetail';

const makeLocalSong = (id: string, title: string, albumName: string, artistName: string): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Music/${albumName}/${id}.flac`,
    folderName: `Music/${albumName}`,
    title,
    titleOrigin: 'import',
    importedMetadata: {
        title,
        titleSource: 'embedded',
        artistNames: [artistName],
        albumName,
    },
    duration: 200_000,
    fileSize: 1024,
    fileLastModified: 1_700_000_000_000,
    fileSignature: `Music/${albumName}/${id}.flac::1024::1700000000000`,
    mimeType: 'audio/flac',
    bitrate: 800_000,
    addedAt: 1_700_000_000_000,
    embeddedMetadataVersion: 2,
});

const makeOnlineSong = (id: string, name: string): SongResult => ({
    id,
    name,
    artists: [{ id: `a-${id}`, name: `Artist ${id}` }],
    album: { id: `al-${id}`, name: `Album ${id}` },
    durationMs: 180_000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
} as unknown as SongResult);

describe('AndroidCollectionDetail reactive subscriptions', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        foliaServiceMocks.playlists.clear();
        foliaServiceMocks.getFoliaPlaylist.mockClear();
        container = document.createElement('div');
        Object.defineProperty(container, 'clientWidth', { value: 390, configurable: true });
        Object.defineProperty(container, 'clientHeight', { value: 844, configurable: true });
        document.body.appendChild(container);
        root = createRoot(container);

        class MockResizeObserver {
            private cb: ResizeObserverCallback;
            constructor(cb: ResizeObserverCallback) {
                this.cb = cb;
            }
            observe(target: Element) {
                this.cb(
                    [
                        {
                            target,
                            contentRect: {
                                width: 390,
                                height: 680,
                                top: 0,
                                left: 0,
                                bottom: 680,
                                right: 390,
                                x: 0,
                                y: 0,
                                toJSON: () => ({}),
                            },
                        } as ResizeObserverEntry,
                    ],
                    this as unknown as ResizeObserver,
                );
            }
            unobserve() {}
            disconnect() {}
        }

        vi.stubGlobal('ResizeObserver', MockResizeObserver);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('reactively updates local_all, local_album, and local_artist when localSongs changes without resetting sticky title', () => {
        const songA = makeLocalSong('l1', 'First Song', 'Album A', 'Artist X');
        const songB = makeLocalSong('l2', 'Second Song', 'Album B', 'Artist Y');
        const songA2 = makeLocalSong('l3', 'Third Song', 'Album A', 'Artist X');

        const localAllCollection: ProviderCollection = {
            id: 'local_all',
            name: 'All Local',
            type: 'local_all',
            providerId: 'local',
        };

        act(() => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection: localAllCollection,
                    providerId: 'local',
                    localSongs: [songA],
                    isSplitPane: true,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
        });

        expect(container.textContent).not.toContain('android.meta.loadingTracks');
        expect(container.querySelectorAll('[data-testid="android-track-row"]')).toHaveLength(1);
        expect(container.textContent).toContain('First Song');

        // Scroll past sticky threshold so sticky title becomes visible.
        const scrollEl = container.querySelector('.android-scroll') as HTMLDivElement;
        expect(scrollEl).not.toBeNull();
        act(() => {
            Object.defineProperty(scrollEl, 'scrollTop', { value: 300, configurable: true, writable: true });
            scrollEl.dispatchEvent(new Event('scroll', { bubbles: true }));
        });
        const stickyTitle = container.querySelector('[data-testid="android-collection-sticky-title"]') as HTMLDivElement;
        expect(stickyTitle.getAttribute('aria-hidden')).toBe('false');

        // Rescan adds songB -> list updates reactively without flashing loading or hiding sticky title.
        act(() => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection: localAllCollection,
                    providerId: 'local',
                    localSongs: [songA, songB],
                    isSplitPane: true,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
        });

        expect(container.textContent).not.toContain('android.meta.loadingTracks');
        expect(container.querySelectorAll('[data-testid="android-track-row"]')).toHaveLength(2);
        expect(container.textContent).toContain('Second Song');
        expect(stickyTitle.getAttribute('aria-hidden')).toBe('false');

        // Switch to local_album and verify reactive add/remove filtering.
        const localAlbumCollection: ProviderCollection = {
            id: 'local_album:Album A',
            name: 'Album A',
            type: 'local_album',
            providerId: 'local',
            providerData: { localAlbumName: 'Album A' },
        };
        act(() => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection: localAlbumCollection,
                    providerId: 'local',
                    localSongs: [songA, songB],
                    isSplitPane: true,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
        });
        expect(container.querySelectorAll('[data-testid="android-track-row"]')).toHaveLength(1);
        expect(container.textContent).toContain('First Song');
        expect(container.textContent).not.toContain('Second Song');

        act(() => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection: localAlbumCollection,
                    providerId: 'local',
                    localSongs: [songA, songB, songA2],
                    isSplitPane: true,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
        });
        expect(container.querySelectorAll('[data-testid="android-track-row"]')).toHaveLength(2);
        expect(container.textContent).toContain('Third Song');

        // Switch to local_artist and verify reactive removal.
        const localArtistCollection: ProviderCollection = {
            id: 'local_artist:Artist X',
            name: 'Artist X',
            type: 'local_artist',
            providerId: 'local',
            providerData: { localArtistName: 'Artist X' },
        };
        act(() => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection: localArtistCollection,
                    providerId: 'local',
                    localSongs: [songA, songB, songA2],
                    isSplitPane: true,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
        });
        expect(container.querySelectorAll('[data-testid="android-track-row"]')).toHaveLength(2);

        act(() => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection: localArtistCollection,
                    providerId: 'local',
                    localSongs: [songB, songA2],
                    isSplitPane: true,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
        });
        expect(container.querySelectorAll('[data-testid="android-track-row"]')).toHaveLength(1);
        expect(container.textContent).toContain('Third Song');
        expect(container.textContent).not.toContain('First Song');
    });

    it('reactively updates folia_playlist tracks via useFoliaPlaylistContent when playlist entries change', async () => {
        const song1 = makeOnlineSong('s1', 'Playlist Track One');
        const song2 = makeOnlineSong('s2', 'Playlist Track Two');
        foliaServiceMocks.playlists.set('pl-1', {
            id: 'pl-1',
            name: 'My Folia Mix',
            isFavorite: false,
            createdAt: 100,
            updatedAt: 100,
            entries: [{ key: 'k1', addedAt: 100, song: song1 }],
        });

        const foliaCollection: ProviderCollection = {
            id: 'pl-1',
            name: 'My Folia Mix',
            type: 'folia_playlist',
            providerId: 'folia',
        };

        await act(async () => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection: foliaCollection,
                    providerId: 'folia',
                    isSplitPane: true,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
        });

        await vi.waitFor(() => {
            expect(container.querySelectorAll('[data-testid="android-track-row"]')).toHaveLength(1);
        });
        expect(container.textContent).toContain('Playlist Track One');

        // Scroll past sticky threshold.
        const scrollEl = container.querySelector('.android-scroll') as HTMLDivElement;
        act(() => {
            Object.defineProperty(scrollEl, 'scrollTop', { value: 300, configurable: true, writable: true });
            scrollEl.dispatchEvent(new Event('scroll', { bubbles: true }));
        });
        const stickyTitle = container.querySelector('[data-testid="android-collection-sticky-title"]') as HTMLDivElement;
        expect(stickyTitle.getAttribute('aria-hidden')).toBe('false');

        // Add a second track to the playlist and notify subscribers.
        foliaServiceMocks.playlists.set('pl-1', {
            id: 'pl-1',
            name: 'My Folia Mix',
            isFavorite: false,
            createdAt: 100,
            updatedAt: 200,
            entries: [
                { key: 'k1', addedAt: 100, song: song1 },
                { key: 'k2', addedAt: 200, song: song2 },
            ],
        });

        await act(async () => {
            foliaServiceMocks.emitChange({ playlistIds: ['pl-1'] });
        });

        await vi.waitFor(() => {
            expect(container.querySelectorAll('[data-testid="android-track-row"]')).toHaveLength(2);
        });
        expect(container.textContent).toContain('Playlist Track Two');
        expect(stickyTitle.getAttribute('aria-hidden')).toBe('false');

        // Remove the first track and notify subscribers.
        foliaServiceMocks.playlists.set('pl-1', {
            id: 'pl-1',
            name: 'My Folia Mix',
            isFavorite: false,
            createdAt: 100,
            updatedAt: 300,
            entries: [{ key: 'k2', addedAt: 200, song: song2 }],
        });

        await act(async () => {
            foliaServiceMocks.emitChange({ playlistIds: ['pl-1'] });
        });

        await vi.waitFor(() => {
            expect(container.querySelectorAll('[data-testid="android-track-row"]')).toHaveLength(1);
        });
        expect(container.textContent).toContain('Playlist Track Two');
        expect(container.textContent).not.toContain('Playlist Track One');
    });
});
