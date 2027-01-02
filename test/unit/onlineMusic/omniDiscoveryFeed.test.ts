import { afterEach, describe, expect, it, vi } from 'vitest';
import { omni } from '@/services/onlineMusic/omni';
import { registerOnlineMusicProvider, unregisterOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import { setSourceStates } from '@/services/onlineMusic/sourceStates';
import { useOnlineProviderAccountStore } from '@/stores/useOnlineProviderAccountStore';
import type { UnifiedSong } from '@/types';
import type { OmniCollection, OnlineMusicProvider, ProviderCapabilities } from '@/types/onlineMusic';

// test/unit/onlineMusic/omniDiscoveryFeed.test.ts
// Unit tests for provider-scoped discovery, home feed aggregation, explore feeds, user albums, and collection dislike guards.

const providerId = 'omni-discovery-feed-test';
const missingProviderId = 'omni-discovery-missing-test';

const baseCapabilities: ProviderCapabilities = {
    search: false,
    playback: true,
    lyrics: false,
    auth: false,
    userLibrary: true,
    playlists: true,
    albums: true,
    artists: false,
    recommendations: true,
    explore: true,
    mutations: false,
    wordByWordLyrics: false,
};

const makeSong = (id: string, owner = providerId): UnifiedSong => ({
    id,
    name: `Song ${id}`,
    artists: [{ id: 'a1', name: 'Artist' }],
    album: { id: 'al1', name: 'Album' },
    durationMs: 180_000,
    sourceRef: { kind: 'online', providerId: owner, mediaId: id },
});

const makeCollection = (id: string, type: OmniCollection['type'] = 'playlist', owner = providerId): OmniCollection => ({
    id,
    type,
    name: `Collection ${id}`,
    providerId: owner,
});

const makeProvider = (overrides: Partial<OnlineMusicProvider> = {}): OnlineMusicProvider => ({
    id: providerId,
    displayName: 'Discovery Test',
    capabilities: baseCapabilities,
    normalizeSong: () => makeSong('1'),
    ...overrides,
});

afterEach(() => {
    setSourceStates({});
    unregisterOnlineMusicProvider(providerId);
    omni.invalidateActiveRequests();
});

describe('omni discovery & provider feed methods', () => {
    it('aggregates getProviderHomeFeed sections, marks partial failures, and rethrows AbortError or total failure', async () => {
        const fmSong = makeSong('fm-1');
        const dailySong = makeSong('daily-1');
        const recCollection = makeCollection('rec-1');

        registerOnlineMusicProvider(makeProvider({
            recommendations: {
                getPersonalFm: vi.fn(async () => [fmSong]),
                getDailySongs: vi.fn(async () => [dailySong]),
                getRecommendedCollections: vi.fn(async () => [recCollection]),
            },
        }));

        await expect(omni.getProviderHomeFeed(providerId, 12)).resolves.toEqual({
            personalFm: [fmSong],
            dailySongs: [dailySong],
            recommendedCollections: [recCollection],
        });

        // Hidden / matching / missing providers return an empty feed without throwing.
        setSourceStates({ [providerId]: 'disabled' });
        await expect(omni.getProviderHomeFeed(providerId)).resolves.toEqual({
            personalFm: [],
            dailySongs: [],
            recommendedCollections: [],
        });
        await expect(omni.getProviderHomeFeed(missingProviderId)).resolves.toEqual({
            personalFm: [],
            dailySongs: [],
            recommendedCollections: [],
        });
        setSourceStates({});

        // Partial failure preserves surviving sections and marks partial: true.
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            unregisterOnlineMusicProvider(providerId);
            registerOnlineMusicProvider(makeProvider({
                recommendations: {
                    getPersonalFm: vi.fn(async () => [fmSong]),
                    getDailySongs: vi.fn(async () => {
                        throw new Error('daily failed');
                    }),
                    getRecommendedCollections: vi.fn(async () => [recCollection]),
                },
            }));

            await expect(omni.getProviderHomeFeed(providerId)).resolves.toEqual({
                personalFm: [fmSong],
                dailySongs: [],
                recommendedCollections: [recCollection],
                partial: true,
            });

            // Shared aggregator also applies to active getHomeFeed.
            useOnlineProviderAccountStore.getState().setActiveProviderId(providerId);
            await expect(omni.getHomeFeed(10)).resolves.toEqual({
                personalFm: [fmSong],
                dailySongs: [],
                recommendedCollections: [recCollection],
                partial: true,
            });

            // AbortError is never downgraded to partial.
            const abortError = new DOMException('aborted', 'AbortError');
            unregisterOnlineMusicProvider(providerId);
            registerOnlineMusicProvider(makeProvider({
                recommendations: {
                    getPersonalFm: vi.fn(async () => [fmSong]),
                    getDailySongs: vi.fn(async () => {
                        throw abortError;
                    }),
                    getRecommendedCollections: vi.fn(async () => [recCollection]),
                },
            }));
            await expect(omni.getProviderHomeFeed(providerId)).rejects.toBe(abortError);

            // Total failure rethrows the first error.
            const firstFailure = new Error('fm failed');
            unregisterOnlineMusicProvider(providerId);
            registerOnlineMusicProvider(makeProvider({
                recommendations: {
                    getPersonalFm: vi.fn(async () => {
                        throw firstFailure;
                    }),
                    getDailySongs: vi.fn(async () => {
                        throw new Error('daily failed');
                    }),
                    getRecommendedCollections: vi.fn(async () => {
                        throw new Error('rec failed');
                    }),
                },
            }));
            await expect(omni.getProviderHomeFeed(providerId)).rejects.toBe(firstFailure);
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('reads getProviderDailySongs for shown providers and returns empty for hidden or missing providers', async () => {
        const dailySong = makeSong('daily-2');
        const getDailySongs = vi.fn(async () => [dailySong]);
        registerOnlineMusicProvider(makeProvider({ recommendations: { getDailySongs } }));

        await expect(omni.getProviderDailySongs(providerId, true)).resolves.toEqual([dailySong]);
        expect(getDailySongs).toHaveBeenCalledWith(true);

        setSourceStates({ [providerId]: 'matching' });
        await expect(omni.getProviderDailySongs(providerId)).resolves.toEqual([]);
        await expect(omni.getProviderDailySongs(missingProviderId)).resolves.toEqual([]);
    });

    it('routes getProviderExploreFeed, getProviderExploreSectionItems, and exploreSongsShownAs', async () => {
        const listened = [makeSong('listened-1')];
        const feedPage = { sections: [{ id: 'sec-1', title: 'Featured', layout: 'row' as const, items: [] }], nextCursor: 'next-1' };
        const itemsPage = { items: [], nextCursor: 'next-2' };
        const shownMap = new Map<string, UnifiedSong | null>([['listened-1', makeSong('shown-1')]]);
        const getFeed = vi.fn(async () => feedPage);
        const getSectionItems = vi.fn(async () => itemsPage);
        const songsShownAs = vi.fn(async () => shownMap);

        registerOnlineMusicProvider(makeProvider({
            explore: { getFeed, getSectionItems, songsShownAs },
        }));

        await expect(omni.getProviderExploreFeed(providerId, 'cur-1', listened)).resolves.toEqual(feedPage);
        expect(getFeed).toHaveBeenCalledWith('cur-1', listened);

        await expect(omni.getProviderExploreSectionItems(providerId, 'sec-cur')).resolves.toEqual(itemsPage);
        expect(getSectionItems).toHaveBeenCalledWith('sec-cur');

        const resolver = omni.exploreSongsShownAs(providerId);
        expect(resolver).not.toBeNull();
        await expect(resolver?.(listened)).resolves.toBe(shownMap);
        expect(songsShownAs).toHaveBeenCalledWith(listened);

        setSourceStates({ [providerId]: 'disabled' });
        await expect(omni.getProviderExploreFeed(providerId)).resolves.toEqual({ sections: [] });
        await expect(omni.getProviderExploreSectionItems(providerId, 'sec-cur')).resolves.toEqual({ items: [] });

        expect(omni.exploreSongsShownAs(missingProviderId)).toBeNull();
    });

    it('reads getProviderUserAlbums and checks canDislikeCollectionSongs', async () => {
        const album = makeCollection('alb-1', 'album');
        const getUserAlbums = vi.fn(async () => ({ items: [album], hasMore: false, nextOffset: 1 }));
        registerOnlineMusicProvider(makeProvider({
            library: {
                getUserPlaylists: async () => ({ items: [], hasMore: false, nextOffset: 0 }),
                getUserAlbums,
            },
            recommendations: {
                dislikeSong: vi.fn(async () => ({ removed: true })),
            },
        }));

        await expect(omni.getProviderUserAlbums(providerId, 'u1', { limit: 20, offset: 0 })).resolves.toEqual({
            items: [album],
            hasMore: false,
            nextOffset: 1,
        });
        expect(getUserAlbums).toHaveBeenCalledWith('u1', 20, 0);
        expect(omni.canDislikeCollectionSongs(album)).toBe(true);

        setSourceStates({ [providerId]: 'disabled' });
        await expect(omni.getProviderUserAlbums(providerId, 'u1', { limit: 20, offset: 5 })).resolves.toEqual({
            items: [],
            hasMore: false,
            nextOffset: 5,
        });

        unregisterOnlineMusicProvider(providerId);
        registerOnlineMusicProvider(makeProvider({ recommendations: {} }));
        expect(omni.canDislikeCollectionSongs(album)).toBe(false);
    });
});
