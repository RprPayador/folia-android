import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    if (typeof (globalThis as { localStorage?: unknown }).localStorage === 'undefined') {
        const map = new Map<string, string>();
        (globalThis as { localStorage?: unknown }).localStorage = {
            get length() {
                return map.size;
            },
            clear: () => { map.clear(); },
            getItem: (key: string) => map.get(key) ?? null,
            key: (index: number) => Array.from(map.keys())[index] ?? null,
            removeItem: (key: string) => { map.delete(key); },
            setItem: (key: string, value: string) => { map.set(key, String(value)); },
        };
    }
});

import { resolveSearchSources } from '../../../src/components/app/search/searchSources';
import { formatSearchTrackDuration } from '../../../src/components/app/search/SearchResultRow';
import { toAndroidTouchArtistCollection } from '../../../src/components/app/search/searchCollectionAdapters';
import { shouldSearchYieldToCollection } from '../../../src/components/app/search/SearchWorkspace';
import { matchesLocalSongArtist } from '../../../src/components/android/AndroidCollectionDetail';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';
import { useCollectionNavigationStore } from '../../../src/stores/useCollectionNavigationStore';
import { useSearchNavigationStore } from '../../../src/stores/useSearchNavigationStore';
import { createSource as createNeteaseSource } from '../../../sources/netease/core';
import type { LocalSong } from '../../../src/types';

// Unit tests covering the Android search root causes:
// 1. NetEase search propagates non-200 / 404 bridge failures instead of silently returning 0 items.
// 2. Federated search participants include both NetEase and Bandcamp anonymously plus local library.
// 3. Search overlay opens cleanly with the selected source from AndroidHomeSurface.

describe('Android search pipeline regression tests', () => {
    afterEach(() => {
        useSearchNavigationStore.setState({
            isSearchOpen: false,
            searchQuery: '',
            submittedQuery: '',
            searchResults: null,
            collectionResults: null,
            searchError: null,
        });
        useAndroidUiStore.setState({
            selectedCollection: null,
            useClassicGrid: false,
        });
        useCollectionNavigationStore.getState().clear();
        vi.restoreAllMocks();
    });

    it('rejects NetEase search when the bridge returns HTTP 404 / non-200 instead of silently returning empty', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => ({
            ok: true,
            status: 200,
            json: async () => ({ code: 404, msg: 'Not Found', data: null }),
        })));

        const def = createNeteaseSource({
            modId: 'netease',
            call: () => Promise.reject(new Error('web')),
            text: key => ({ i18nKey: key }),
            translate: key => key,
            error: (code, message) => Object.assign(new Error(message), { code }),
            isPureMusicText: () => false,
            pageStore: () => ({
                get: (key) => (key === 'cookie' ? 'MUSIC_U=unit_test_cookie' : null),
                set: () => {},
                keys: () => ['cookie'],
            }),
            web: { apiBase: '/__folia_source_api/netease' },
        });

        await expect(def.capabilities['search@1']!.searchSongs('月光', 30, 0)).rejects.toThrow();
        await expect(def.capabilities['search@1']!.searchAlbums!('月光', 30, 0)).rejects.toThrow();
        await expect(def.capabilities['search@1']!.searchPlaylists!('月光', 30, 0)).rejects.toThrow();
    });

    it('includes active source, anonymous streaming sources (Bandcamp), and local library in federated search sources', () => {
        const sources = resolveSearchSources({
            providers: [
                {
                    providerId: 'netease',
                    displayName: '网易云音乐',
                    shortName: '网易云',
                    availability: { configured: true },
                    requiresAccount: false,
                    status: 'anonymous',
                    user: null,
                    collections: [],
                },
                {
                    providerId: 'bandcamp',
                    displayName: 'Bandcamp',
                    shortName: 'Bandcamp',
                    availability: { configured: true },
                    requiresAccount: false,
                    status: 'anonymous',
                    user: null,
                    collections: [],
                },
            ],
            activeProviderId: 'netease',
            hasLocalSongs: true,
            navidromeReady: false,
        });
        expect(sources).toEqual(['netease', 'bandcamp', 'local']);
    });

    it('opens search overlay targeting the requested source tab', () => {
        useSearchNavigationStore.getState().openSearchOverlay('bandcamp');
        const state = useSearchNavigationStore.getState();
        expect(state.isSearchOpen).toBe(true);
        expect(state.searchSourceTab).toBe('bandcamp');
        expect(state.searchError).toBeNull();
    });

    it('switches source tabs even when query is empty and signals auto-search when query is present', () => {
        const store = useSearchNavigationStore.getState();
        store.openSearchOverlay('netease');

        // Switching source tab with empty query switches tab cleanly without triggering search.
        const emptySwitch = useSearchNavigationStore.getState().selectSearchSource('bandcamp');
        expect(emptySwitch.shouldSearch).toBe(false);
        expect(useSearchNavigationStore.getState().searchSourceTab).toBe('bandcamp');

        // Typing a query and switching to SoundCloud sets loading state and signals auto-search.
        useSearchNavigationStore.getState().setSearchQuery('Radiohead');
        const populatedSwitch = useSearchNavigationStore.getState().selectSearchSource('soundcloud');
        expect(populatedSwitch.shouldSearch).toBe(true);
        expect(populatedSwitch.sourceTab).toBe('soundcloud');
        expect(populatedSwitch.query).toBe('Radiohead');
        expect(useSearchNavigationStore.getState().searchSourceTab).toBe('soundcloud');
        expect(useSearchNavigationStore.getState().isSearching).toBe(true);
        expect(useSearchNavigationStore.getState().searchResults).toBeNull();

        // When a non-empty cached entry exists for the target source, restore immediately without re-searching.
        const cachedTrack = {
            id: 'bc:t:1',
            name: 'Creep',
            artists: [{ id: 'bc:b:1', name: 'Radiohead' }],
            album: { id: 'bc:a:1', name: 'Pablo Honey' },
            durationMs: 238000,
        };
        useSearchNavigationStore.setState(prev => ({
            searchCache: {
                ...prev.searchCache,
                'bandcamp:song:radiohead': {
                    results: [cachedTrack as never],
                    collections: [],
                    offset: 1,
                    hasMore: false,
                    total: 1,
                    scrollTop: 0,
                },
            },
        }));
        const cachedSwitch = useSearchNavigationStore.getState().selectSearchSource('bandcamp');
        expect(cachedSwitch.shouldSearch).toBe(false);
        expect(useSearchNavigationStore.getState().isSearching).toBe(false);
        expect(useSearchNavigationStore.getState().searchResults).toHaveLength(1);
    });

    it('hides unknown or zero durations in search rows instead of displaying fake 0:00 while keeping real durations', () => {
        expect(formatSearchTrackDuration(0)).toBeNull();
        expect(formatSearchTrackDuration(undefined)).toBeNull();
        expect(formatSearchTrackDuration(null)).toBeNull();
        expect(formatSearchTrackDuration(-1000)).toBeNull();
        expect(formatSearchTrackDuration(Number.NaN)).toBeNull();
        expect(formatSearchTrackDuration(212_000)).toBe('3:32');
        expect(formatSearchTrackDuration(65_000)).toBe('1:05');
    });

    it('routes online and local artist taps to Android Touch Home selectedCollection without pushing to Classic Grid stack', () => {
        const onlineTouch = toAndroidTouchArtistCollection({
            source: 'online',
            providerId: 'netease',
            id: 6452,
            name: '周杰伦',
            type: 'artist',
            coverUrl: 'https://example.com/jay.jpg',
        }, '周杰伦');

        expect(onlineTouch).toEqual({
            id: 6452,
            providerId: 'netease',
            type: 'artist',
            name: '周杰伦',
            coverUrl: 'https://example.com/jay.jpg',
        });

        useAndroidUiStore.getState().setSelectedCollection(onlineTouch);
        expect(useAndroidUiStore.getState().selectedCollection?.type).toBe('artist');
        expect(useCollectionNavigationStore.getState().snapshot).toBeNull();

        const localTouch = toAndroidTouchArtistCollection({
            source: 'local',
            id: 'artist-entity-1',
            entityId: 'artist-entity-1',
            name: 'Aimer',
            type: 'artist',
            coverUrl: 'https://example.com/aimer.jpg',
            songIds: ['song-1'],
        }, 'Aimer');

        expect(localTouch).toEqual({
            id: 'local_artist:Aimer',
            providerId: 'local',
            type: 'local_artist',
            name: 'Aimer',
            coverUrl: 'https://example.com/aimer.jpg',
            providerData: { localArtistName: 'Aimer' },
        });

        useAndroidUiStore.getState().setSelectedCollection(localTouch);
        expect(useAndroidUiStore.getState().selectedCollection?.type).toBe('local_artist');
        expect(useCollectionNavigationStore.getState().snapshot).toBeNull();

        // Unsupported sources on Touch Home (such as navidrome) return null instead of pushing to collection stack.
        const navidromeTouch = toAndroidTouchArtistCollection({
            source: 'navidrome',
            id: 'nd-artist-1',
            name: 'Navidrome Artist',
            type: 'artist',
        }, 'Navidrome Artist');
        expect(navidromeTouch).toBeNull();
        expect(useCollectionNavigationStore.getState().snapshot).toBeNull();
    });

    it('matches local songs against multi-artist onlineMetadata and importedMetadata lists', () => {
        const songWithBoth = {
            id: 'local-1',
            importedMetadata: {
                title: 'Duet',
                titleSource: 'embedded',
                artistNames: ['Artist A', 'Artist B'],
            },
            onlineMetadata: {
                source: 'netease',
                artists: [{ id: 1, name: 'Online Artist' }, { id: 2, name: 'Featured Artist' }],
                matchMode: 'auto',
                matchedAt: 1,
            },
        } as unknown as LocalSong;

        expect(matchesLocalSongArtist(songWithBoth, 'Online Artist')).toBe(true);
        expect(matchesLocalSongArtist(songWithBoth, 'Featured Artist')).toBe(true);
        expect(matchesLocalSongArtist(songWithBoth, 'Artist B')).toBe(true);
        expect(matchesLocalSongArtist(songWithBoth, 'Other Artist')).toBe(false);
        expect(matchesLocalSongArtist(songWithBoth, '   ')).toBe(false);
    });

    it('keeps SearchWorkspace at z-[140] on Android Touch Home even if collection navigation stack is non-empty', () => {
        // Android Touch Home: never yields to GridViewOverlayHost stack
        expect(shouldSearchYieldToCollection(true, true, false)).toBe(false);
        expect(shouldSearchYieldToCollection(false, true, false)).toBe(false);

        // Android Classic Grid: yields when collection stack is non-empty
        expect(shouldSearchYieldToCollection(true, true, true)).toBe(true);
        expect(shouldSearchYieldToCollection(false, true, true)).toBe(false);

        // Desktop / Web: yields when collection stack is non-empty
        expect(shouldSearchYieldToCollection(true, false, false)).toBe(true);
        expect(shouldSearchYieldToCollection(false, false, false)).toBe(false);
    });
});
