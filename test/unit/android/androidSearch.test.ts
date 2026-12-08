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
import { useSearchNavigationStore } from '../../../src/stores/useSearchNavigationStore';
import { createSource as createNeteaseSource } from '../../../sources/netease/core';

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
});
