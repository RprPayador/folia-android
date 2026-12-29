// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong } from '../../../src/types';
import type { FoliaPlaylist } from '../../../src/types/foliaPlaylist';
import type { OmniCollection, ProviderCollection } from '../../../src/types/onlineMusic';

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
import { omni } from '../../../src/services/onlineMusic/omni';

type TrackPage = Awaited<ReturnType<typeof omni.getCollectionTracks>>;
type TrackItem = TrackPage['items'][number];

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

const makeOnlineSong = (id: string, name: string): TrackItem => ({
    id,
    name,
    artists: [{ id: `a-${id}`, name: `Artist ${id}` }],
    album: { id: `al-${id}`, name: `Album ${id}` },
    durationMs: 180_000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
} as unknown as TrackItem);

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

    it('resets isLoadingMore when refresh preempts an in-flight loadMore request and ignores stale completion', async () => {
        const createDeferred = <T,>() => {
            let resolve!: (value: T) => void;
            let reject!: (reason?: unknown) => void;
            const promise = new Promise<T>((res, rej) => {
                resolve = res;
                reject = rej;
            });
            return { promise, resolve, reject };
        };

        const findLoadMoreButton = () => Array.from(container.querySelectorAll('button')).find(
            button => button.textContent?.includes('android.streaming.loadMore'),
        ) as HTMLButtonElement | undefined;

        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(omni, 'getProviderLabel').mockReturnValue('NetEase');
        vi.spyOn(omni, 'getProviderMark').mockReturnValue(null);

        const staleLoadMore = createDeferred<TrackPage>();
        const refreshedLoadMore = createDeferred<TrackPage>();
        let initialCalls = 0;
        let pageTwoCalls = 0;

        const getTracksSpy = vi.spyOn(omni, 'getCollectionTracks').mockImplementation(
            async (_collection: OmniCollection, opts?: { limit?: number; offset?: number }) => {
                const offset = opts?.offset ?? 0;
                if (offset === 0) {
                    initialCalls += 1;
                    return {
                        items: [makeOnlineSong(`p1-${initialCalls}`, `Initial Track ${initialCalls}`)],
                        total: 2,
                        hasMore: true,
                        nextOffset: 100,
                    };
                }
                pageTwoCalls += 1;
                return pageTwoCalls === 1 ? staleLoadMore.promise : refreshedLoadMore.promise;
            },
        );

        const remoteCollection: ProviderCollection = {
            id: 'remote-pl-1',
            name: 'Remote Mix',
            type: 'playlist',
            providerId: 'netease',
        };

        await act(async () => {
            root.render(
                React.createElement(AndroidCollectionDetail, {
                    collection: remoteCollection,
                    providerId: 'netease',
                    isSplitPane: true,
                    onPlaySong: vi.fn(),
                    onClose: vi.fn(),
                }),
            );
        });

        await vi.waitFor(() => {
            expect(container.textContent).toContain('Initial Track 1');
            expect(findLoadMoreButton()).toBeDefined();
        });

        // Start loadMore (gen 1) and keep it pending.
        await act(async () => {
            findLoadMoreButton()!.click();
        });
        expect(findLoadMoreButton()?.disabled).toBe(true);
        expect(pageTwoCalls).toBe(1);

        // Trigger refresh while gen 1 loadMore is still pending.
        const refreshButton = container.querySelector('button[aria-label="android.actions.refresh"]') as HTMLButtonElement;
        expect(refreshButton).not.toBeNull();
        await act(async () => {
            refreshButton.click();
        });

        await vi.waitFor(() => {
            expect(container.textContent).toContain('Initial Track 2');
            expect(findLoadMoreButton()?.disabled).toBe(false);
        });

        // Click loadMore again on refreshed generation (gen 2) and verify it is not deadlocked.
        await act(async () => {
            findLoadMoreButton()!.click();
        });
        expect(pageTwoCalls).toBe(2);
        expect(findLoadMoreButton()?.disabled).toBe(true);

        // Rejecting the stale gen 1 loadMore must not surface an error or clear gen 2's loading state.
        await act(async () => {
            staleLoadMore.reject(new Error('stale timeout'));
            await Promise.resolve();
        });
        expect(container.querySelector('[data-testid="android-collection-load-more-error"]')).toBeNull();
        expect(findLoadMoreButton()?.disabled).toBe(true);

        // Resolving gen 2 loadMore appends the new page cleanly.
        await act(async () => {
            refreshedLoadMore.resolve({
                items: [makeOnlineSong('p2-2', 'Refreshed Page Two Track')],
                total: 2,
                hasMore: false,
                nextOffset: 200,
            });
        });

        await vi.waitFor(() => {
            expect(container.textContent).toContain('Refreshed Page Two Track');
        });
        expect(container.textContent).not.toContain('Initial Track 1');
        expect(getTracksSpy).toHaveBeenCalledTimes(4);
        warnSpy.mockRestore();
    });

    it('resets isLoadingMore across split-pane collection switches with instance reuse', async () => {
        const createDeferred = <T,>() => {
            let resolve!: (value: T) => void;
            let reject!: (reason?: unknown) => void;
            const promise = new Promise<T>((res, rej) => {
                resolve = res;
                reject = rej;
            });
            return { promise, resolve, reject };
        };

        const findLoadMoreButton = () => Array.from(container.querySelectorAll('button')).find(
            button => button.textContent?.includes('android.streaming.loadMore'),
        ) as HTMLButtonElement | undefined;

        vi.spyOn(omni, 'getProviderLabel').mockReturnValue('NetEase');
        vi.spyOn(omni, 'getProviderMark').mockReturnValue(null);

        const collectionALoadMore = createDeferred<TrackPage>();
        const collectionBLoadMore = createDeferred<TrackPage>();
        const collectionCLoadMore = createDeferred<TrackPage>();

        vi.spyOn(omni, 'getCollectionTracks').mockImplementation(
            async (collection: OmniCollection, opts?: { limit?: number; offset?: number }) => {
                const offset = opts?.offset ?? 0;
                if (offset === 0) {
                    return {
                        items: [makeOnlineSong(`${collection.id}-p1`, `${collection.name} Track 1`)],
                        total: 2,
                        hasMore: true,
                        nextOffset: 100,
                    };
                }
                if (collection.id === 'remote-a') return collectionALoadMore.promise;
                if (collection.id === 'remote-b') return collectionBLoadMore.promise;
                return collectionCLoadMore.promise;
            },
        );

        const collectionA: ProviderCollection = {
            id: 'remote-a',
            name: 'Collection A',
            type: 'playlist',
            providerId: 'netease',
        };
        const collectionB: ProviderCollection = {
            id: 'remote-b',
            name: 'Collection B',
            type: 'playlist',
            providerId: 'netease',
        };
        const localCollection: ProviderCollection = {
            id: 'local_all',
            name: 'All Local',
            type: 'local_all',
            providerId: 'local',
        };
        const collectionC: ProviderCollection = {
            id: 'remote-c',
            name: 'Collection C',
            type: 'playlist',
            providerId: 'netease',
        };
        const localSong = makeLocalSong('loc-1', 'Local Track 1', 'Album L', 'Artist L');

        const renderCollection = async (collection: ProviderCollection, providerId: string) => {
            await act(async () => {
                root.render(
                    React.createElement(AndroidCollectionDetail, {
                        collection,
                        providerId,
                        localSongs: [localSong],
                        isSplitPane: true,
                        onPlaySong: vi.fn(),
                        onClose: vi.fn(),
                    }),
                );
            });
        };

        // 1) Collection A starts loadMore and stays pending.
        await renderCollection(collectionA, 'netease');
        await vi.waitFor(() => {
            expect(container.textContent).toContain('Collection A Track 1');
            expect(findLoadMoreButton()?.disabled).toBe(false);
        });
        await act(async () => {
            findLoadMoreButton()!.click();
        });
        expect(findLoadMoreButton()?.disabled).toBe(true);

        // 2) Switch directly to Collection B on the same component instance (no key).
        await renderCollection(collectionB, 'netease');
        await vi.waitFor(() => {
            expect(container.textContent).toContain('Collection B Track 1');
            expect(findLoadMoreButton()?.disabled).toBe(false);
        });

        // Stale resolution from Collection A must be ignored.
        await act(async () => {
            collectionALoadMore.resolve({
                items: [makeOnlineSong('remote-a-p2', 'Stale Collection A Track 2')],
                total: 2,
                hasMore: false,
                nextOffset: 200,
            });
        });
        expect(container.textContent).not.toContain('Stale Collection A Track 2');

        // Start loadMore on Collection B, keep it pending, then switch to local collection and back to Collection C.
        await act(async () => {
            findLoadMoreButton()!.click();
        });
        expect(findLoadMoreButton()?.disabled).toBe(true);

        await renderCollection(localCollection, 'local');
        expect(container.textContent).toContain('Local Track 1');

        await renderCollection(collectionC, 'netease');
        await vi.waitFor(() => {
            expect(container.textContent).toContain('Collection C Track 1');
            expect(findLoadMoreButton()?.disabled).toBe(false);
        });

        // Collection C can paginate normally.
        await act(async () => {
            findLoadMoreButton()!.click();
        });
        expect(findLoadMoreButton()?.disabled).toBe(true);

        await act(async () => {
            collectionCLoadMore.resolve({
                items: [makeOnlineSong('remote-c-p2', 'Collection C Track 2')],
                total: 2,
                hasMore: false,
                nextOffset: 200,
            });
        });

        await vi.waitFor(() => {
            expect(container.textContent).toContain('Collection C Track 2');
        });
        expect(container.querySelector('[data-testid="android-collection-load-more-error"]')).toBeNull();

        // Settle Collection B's stale promise to avoid dangling promise handles.
        await act(async () => {
            collectionBLoadMore.resolve({
                items: [makeOnlineSong('remote-b-p2', 'Stale Collection B Track 2')],
                total: 2,
                hasMore: false,
                nextOffset: 200,
            });
        });
        expect(container.textContent).not.toContain('Stale Collection B Track 2');
    });
});
