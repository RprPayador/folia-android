import { afterEach, describe, expect, it, vi } from 'vitest';
import { omni } from '@/services/onlineMusic/omni';
import { registerOnlineMusicProvider, unregisterOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import { setSourceStates } from '@/services/onlineMusic/sourceStates';
import type { UnifiedSong } from '@/types';
import type { OmniCollection, OnlineMusicProvider, ProviderCapabilities } from '@/types/onlineMusic';

// test/unit/onlineMusic/omniCatalogAndRaw.test.ts
// Unit tests for request generation, provider metadata/ordering, collection detail, catalog ref resolution, and raw param checks.

const providerA = 'omni-catalog-raw-a';
const providerB = 'omni-catalog-raw-b';
const missingProvider = 'omni-catalog-raw-missing';

const baseCapabilities: ProviderCapabilities = {
    search: false,
    playback: true,
    lyrics: false,
    auth: false,
    userLibrary: true,
    playlists: true,
    albums: true,
    artists: true,
    recommendations: false,
    mutations: true,
    likes: true,
    wordByWordLyrics: false,
};

const makeSong = (id: string, owner = providerA): UnifiedSong => ({
    id,
    name: `Song ${id}`,
    artists: [{ id: 'a1', name: 'Artist' }],
    album: { id: 'al1', name: 'Album' },
    durationMs: 120_000,
    sourceRef: { kind: 'online', providerId: owner, mediaId: id },
});

const localSong: UnifiedSong = {
    id: 'local-1',
    name: 'Local Song',
    artists: [{ id: '', name: 'Local Artist' }],
    album: { id: '', name: 'Local Album' },
    durationMs: 120_000,
    sourceRef: { kind: 'local', mediaId: 'local-1' },
};

const makeProvider = (id: string, overrides: Partial<OnlineMusicProvider> = {}): OnlineMusicProvider => ({
    id,
    displayName: `Provider ${id}`,
    shortName: `Short ${id}`,
    shortNameKey: `source.${id}.short`,
    capabilities: baseCapabilities,
    normalizeSong: () => makeSong('1', id),
    ...overrides,
});

afterEach(() => {
    setSourceStates({});
    unregisterOnlineMusicProvider(providerA);
    unregisterOnlineMusicProvider(providerB);
});

describe('omni metadata, catalog detail/refs, and raw param checks', () => {
    it('tracks getActiveRequestGeneration across invalidateActiveRequests calls', () => {
        const before = omni.getActiveRequestGeneration();
        omni.invalidateActiveRequests();
        expect(omni.getActiveRequestGeneration()).toBe(before + 1);
    });

    it('reports isSourceSwitchedOn, getProviderNaming, sortSourceIds, and sourceHasLikes', () => {
        registerOnlineMusicProvider(makeProvider(providerA, {
            mutations: { likeSong: vi.fn(async () => undefined) },
        }));
        registerOnlineMusicProvider(makeProvider(providerB, {
            capabilities: { ...baseCapabilities, likes: false },
        }));

        expect(omni.isSourceSwitchedOn(providerA)).toBe(true);
        setSourceStates({ [providerA]: 'matching' });
        expect(omni.isSourceSwitchedOn(providerA)).toBe(false);
        // Naming stays available even when switched to matching-only.
        expect(omni.getProviderNaming(providerA)).toEqual({
            displayName: `Provider ${providerA}`,
            shortName: `Short ${providerA}`,
            shortNameKey: `source.${providerA}.short`,
        });
        expect(omni.getProviderNaming(missingProvider)).toBeNull();

        const sorted = omni.sortSourceIds([missingProvider, providerB, providerA]);
        expect(sorted.indexOf(providerA)).toBeLessThan(sorted.indexOf(providerB));
        expect(sorted[sorted.length - 1]).toBe(missingProvider);

        expect(omni.sourceHasLikes(providerA)).toBe(true);
        expect(omni.sourceHasLikes(providerB)).toBe(false);
        expect(omni.sourceHasLikes(missingProvider)).toBe(false);
    });

    it('dispatches getCollectionDetail by collection type and falls back to the input collection', async () => {
        const album: OmniCollection = { id: 'al-1', type: 'album', name: 'Album', providerId: providerA };
        const enrichedAlbum: OmniCollection = { ...album, description: 'Full album detail' };
        const playlist: OmniCollection = { id: 'pl-1', type: 'playlist', name: 'Playlist', providerId: providerA };
        const enrichedPlaylist: OmniCollection = { ...playlist, description: 'Full playlist detail' };
        const cloud: OmniCollection = { id: 'cl-1', type: 'cloud', name: 'Cloud', providerId: providerA };

        const getAlbumDetail = vi.fn(async () => enrichedAlbum);
        const getPlaylistDetail = vi.fn(async () => enrichedPlaylist);

        registerOnlineMusicProvider(makeProvider(providerA, {
            catalog: { getAlbumDetail, getPlaylistDetail },
        }));

        await expect(omni.getCollectionDetail(album)).resolves.toBe(enrichedAlbum);
        expect(getAlbumDetail).toHaveBeenCalledWith('al-1', album);

        await expect(omni.getCollectionDetail(playlist)).resolves.toBe(enrichedPlaylist);
        expect(getPlaylistDetail).toHaveBeenCalledWith('pl-1', playlist);

        await expect(omni.getCollectionDetail(cloud)).resolves.toBe(cloud);
    });

    it('checks canResolveCatalogRef and resolves via resolveCatalogRefs', async () => {
        const song = makeSong('s-1');
        const hydrated = { ...song, album: { id: 'al-resolved', name: 'Resolved Album' } };
        const resolveSongCatalogRefs = vi.fn(async () => hydrated);

        registerOnlineMusicProvider(makeProvider(providerA, {
            catalog: { resolveSongCatalogRefs },
        }));

        expect(omni.canResolveCatalogRef(song, 'album')).toBe(true);
        expect(omni.canResolveCatalogRef(localSong, 'album')).toBe(false);

        await expect(omni.resolveCatalogRefs(song)).resolves.toBe(hydrated);
        expect(resolveSongCatalogRefs).toHaveBeenCalledWith(song);
        await expect(omni.resolveCatalogRefs(localSong)).resolves.toBe(localSong);

        unregisterOnlineMusicProvider(providerA);
        registerOnlineMusicProvider(makeProvider(providerA, { catalog: {} }));
        expect(omni.canResolveCatalogRef(song, 'artist')).toBe(false);
        await expect(omni.resolveCatalogRefs(song)).resolves.toBe(song);
    });

    it('validates raw parameters via checkRawParams', () => {
        const checkParams = vi.fn((endpoint: string, params: Record<string, unknown>) => (
            endpoint === 'song/detail' && typeof params.id !== 'number' ? 'id must be a number' : null
        ));

        registerOnlineMusicProvider(makeProvider(providerA, {
            raw: {
                backend: { name: 'test-api', version: '1.0.0' },
                reservedParams: ['cookie'],
                credentialFields: [],
                describeEndpoint: () => null,
                checkParams,
                request: async () => null,
            },
        }));

        expect(omni.checkRawParams(providerA, 'song/detail', { id: 'bad' })).toBe('id must be a number');
        expect(omni.checkRawParams(providerA, 'song/detail', { id: 42 })).toBeNull();
        expect(omni.checkRawParams(missingProvider, 'song/detail', { id: 'bad' })).toBeNull();
    });
});
