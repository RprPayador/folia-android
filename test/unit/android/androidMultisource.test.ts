import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ANDROID_STREAMING_LAYOUT_STORAGE_KEY,
    ANDROID_STREAMING_MENU_EXPANDED_STORAGE_KEY,
    ANDROID_STREAMING_SOURCES_STORAGE_KEY,
    readInitialStreamingMultiSourceLayout,
    resolveEffectiveStreamingSubTab,
    resolveSelectedStreamingSources,
    useAndroidUiStore,
} from '../../../src/components/android/androidUiStore';
import {
    computeStreamingBottomPadding,
    formatProviderAccordionHeading,
    formatStreamingSectionHeading,
    formatStreamingSubSectionTitle,
    groupStreamingSectionsByProvider,
    resolveAccordionExpandedId,
    resolveExpandedCarouselSection,
    resolveSectionDisplayCount,
    resolveStreamingProviderAvatarSrc,
    toggleAccordionSectionId,
} from '../../../src/components/android/AndroidHomeSections';
import { resolveFullscreenTrackInfoLayout } from '../../../src/components/android/AndroidPlayerOverlay';
import {
    mergeProviderAlbumPage,
    resolveProviderPlaylistCollections,
} from '../../../src/components/android/useAndroidStreamingFeeds';
import {
    extractSourceVerificationUrl,
    getExternalSourceLoginUrl,
    isWhitelistedVerificationUrl,
    launchOfficialSourceApp,
    openExternalSourceLogin,
    openExternalSourceLoginDetailed,
    queryInstalledOfficialSourceApps,
    recognizeClipboardAuthText,
} from '../../../src/components/android/androidSourceAuthHelpers';
import {
    createAndroidSourceProxyClient,
    resetPreviewSourceProxyAuth,
} from '../../../src/services/androidSourceProxy';
import { resolveCorsSafeImageUrl } from '../../../src/utils/colorExtractor';
import { registerCoverUrlRule } from '../../../src/utils/coverUrl';

// Unit tests for Android multi-source streaming UI store, adaptive sub-tab fallback, and generic source proxy client.

const createMemoryStorage = (): Storage => {
    const map = new Map<string, string>();
    return {
        get length() {
            return map.size;
        },
        clear: () => {
            map.clear();
        },
        getItem: (key: string) => map.get(key) ?? null,
        key: (index: number) => Array.from(map.keys())[index] ?? null,
        removeItem: (key: string) => {
            map.delete(key);
        },
        setItem: (key: string, value: string) => {
            map.set(key, String(value));
        },
    };
};

describe('Android multi-source streaming store & helpers', () => {
    const originalWindow = (globalThis as { window?: unknown }).window;
    const originalLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
    let storage: Storage;

    beforeEach(() => {
        storage = createMemoryStorage();
        const sessionStorage = createMemoryStorage();
        (globalThis as { localStorage?: Storage }).localStorage = storage;
        (globalThis as unknown as { window?: Record<string, unknown> }).window = {
            localStorage: storage,
            sessionStorage,
        };
    });

    afterEach(() => {
        useAndroidUiStore.setState({
            activeSection: 'streaming',
            activeTab: 'playlists',
            selectedStreamingSources: null,
            isStreamingMenuExpanded: false,
            streamingMultiSourceLayout: 'accordion',
            expandedCarouselSectionId: null,
            isMobileStreamingMenuOpen: false,
            selectedCollection: null,
            isCookieDialogOpen: false,
            cookieDialogProviderId: null,
        });
        (globalThis as { window?: unknown }).window = originalWindow;
        (globalThis as { localStorage?: unknown }).localStorage = originalLocalStorage;
    });

    it('defaults to all registered sources when unconfigured and persists multi-select toggles', () => {
        const available = ['netease', 'bandcamp'];
        expect(resolveSelectedStreamingSources(null, available)).toEqual(['netease', 'bandcamp']);

        useAndroidUiStore.getState().toggleStreamingSource('netease', available);
        expect(useAndroidUiStore.getState().selectedStreamingSources).toEqual(['bandcamp']);
        expect(storage.getItem(ANDROID_STREAMING_SOURCES_STORAGE_KEY)).toBe('["bandcamp"]');

        useAndroidUiStore.getState().toggleStreamingSource('netease', available);
        expect(useAndroidUiStore.getState().selectedStreamingSources).toEqual(['netease', 'bandcamp']);
    });

    it('hides playlists tab automatically when selected sources do not support playlists', () => {
        // Only Bandcamp selected & signed out -> falls to recommended (Discover)
        expect(resolveEffectiveStreamingSubTab('playlists', false, false)).toBe('recommended');
        // Only Bandcamp selected & signed in -> falls to albums (Collection / Wishlist)
        expect(resolveEffectiveStreamingSubTab('playlists', false, true)).toBe('albums');
        // Playlists supported -> stays on playlists
        expect(resolveEffectiveStreamingSubTab('playlists', true, true)).toBe('playlists');
        // Explicit albums/recommended choice is preserved
        expect(resolveEffectiveStreamingSubTab('recommended', true, true)).toBe('recommended');
    });

    it('tracks cookieDialogProviderId and resets it on overlay close', () => {
        useAndroidUiStore.getState().setCookieDialogOpen(true, 'bandcamp');
        expect(useAndroidUiStore.getState().isCookieDialogOpen).toBe(true);
        expect(useAndroidUiStore.getState().cookieDialogProviderId).toBe('bandcamp');

        expect(useAndroidUiStore.getState().closeTopOverlay('home')).toBe(true);
        expect(useAndroidUiStore.getState().isCookieDialogOpen).toBe(false);
        expect(useAndroidUiStore.getState().cookieDialogProviderId).toBeNull();
    });

    it('supports three-source (NetEase + Bandcamp + SoundCloud) multi-select persistence and section heading dedup', () => {
        const available = ['netease', 'bandcamp', 'soundcloud'];
        expect(resolveSelectedStreamingSources(null, available)).toEqual(['netease', 'bandcamp', 'soundcloud']);

        // Deselect NetEase and Bandcamp -> SoundCloud-only mode persists cleanly.
        useAndroidUiStore.getState().toggleStreamingSource('netease', available);
        useAndroidUiStore.getState().toggleStreamingSource('bandcamp', available);
        expect(useAndroidUiStore.getState().selectedStreamingSources).toEqual(['soundcloud']);
        expect(storage.getItem(ANDROID_STREAMING_SOURCES_STORAGE_KEY)).toBe('["soundcloud"]');

        // Re-selecting NetEase preserves canonical source ordering.
        useAndroidUiStore.getState().toggleStreamingSource('netease', available);
        expect(useAndroidUiStore.getState().selectedStreamingSources).toEqual(['netease', 'soundcloud']);

        // Prevents duplicated source name prefix in streaming section headings.
        expect(formatStreamingSectionHeading('Bandcamp', 'Bandcamp Discover')).toBe('Bandcamp · Discover');
        expect(formatStreamingSectionHeading('Bandcamp', 'Discover')).toBe('Bandcamp · Discover');
        expect(formatStreamingSectionHeading('SoundCloud', 'Stream 动态流')).toBe('SoundCloud · Stream 动态流');
    });

    it('persists left-rail collapsible streaming submenu state and closes portrait dropdown via Back overlay', () => {
        expect(useAndroidUiStore.getState().isStreamingMenuExpanded).toBe(false);

        useAndroidUiStore.getState().toggleStreamingMenuExpanded();
        expect(useAndroidUiStore.getState().isStreamingMenuExpanded).toBe(true);
        expect(storage.getItem(ANDROID_STREAMING_MENU_EXPANDED_STORAGE_KEY)).toBe('true');

        useAndroidUiStore.getState().setStreamingMenuExpanded(false);
        expect(useAndroidUiStore.getState().isStreamingMenuExpanded).toBe(false);
        expect(storage.getItem(ANDROID_STREAMING_MENU_EXPANDED_STORAGE_KEY)).toBe('false');

        // Portrait dropdown opens, closes via Back (closeTopOverlay), and resets on section change.
        useAndroidUiStore.getState().toggleMobileStreamingMenuOpen();
        expect(useAndroidUiStore.getState().isMobileStreamingMenuOpen).toBe(true);
        expect(useAndroidUiStore.getState().closeTopOverlay('home')).toBe(true);
        expect(useAndroidUiStore.getState().isMobileStreamingMenuOpen).toBe(false);

        useAndroidUiStore.getState().setMobileStreamingMenuOpen(true);
        useAndroidUiStore.getState().setActiveSection('local');
        expect(useAndroidUiStore.getState().isMobileStreamingMenuOpen).toBe(false);
    });

    it('never leaks another provider fallback playlists into a signed-out or empty provider section', () => {
        const neteaseFallbacks = [
            { providerId: 'netease', id: '1', name: 'NetEase Favorite', type: 'playlist' },
            { providerId: 'netease', id: '2', name: 'NetEase Night', type: 'playlist' },
        ];
        // Signed-out SoundCloud must always have 0 playlists, even when sole selected source.
        expect(resolveProviderPlaylistCollections(
            { providerId: 'soundcloud', user: null, collections: [] },
            neteaseFallbacks,
        )).toEqual([]);
        // Signed-in SoundCloud with 0 playlists must NOT borrow NetEase fallbacks.
        expect(resolveProviderPlaylistCollections(
            { providerId: 'soundcloud', user: { id: 'u1', nickname: 'SC User' }, collections: [] },
            neteaseFallbacks,
        )).toEqual([]);
        // Signed-in NetEase with empty provider.collections may use its own matching fallbackPlaylists.
        expect(resolveProviderPlaylistCollections(
            { providerId: 'netease', user: { id: 'u2', nickname: 'NE User' }, collections: [] },
            neteaseFallbacks,
        )).toHaveLength(2);
    });

    it('persists streamingMultiSourceLayout (accordion default / carousel switch) and handles Scheme 1 & Scheme 3 state transitions', () => {
        expect(readInitialStreamingMultiSourceLayout()).toBe('accordion');
        expect(useAndroidUiStore.getState().streamingMultiSourceLayout).toBe('accordion');

        useAndroidUiStore.getState().setStreamingMultiSourceLayout('carousel');
        expect(useAndroidUiStore.getState().streamingMultiSourceLayout).toBe('carousel');
        expect(storage.getItem(ANDROID_STREAMING_LAYOUT_STORAGE_KEY)).toBe('carousel');
        expect(readInitialStreamingMultiSourceLayout()).toBe('carousel');

        // Scheme 1 (Accordion): defaults to first section, switches on tap, collapses on active re-tap, recovers on stale id.
        const sections = [
            { id: 'albums:netease:saved', items: new Array(60).fill(null), totalCount: 168 },
            { id: 'albums:bandcamp:collection', items: new Array(30).fill(null), totalCount: 142 },
            { id: 'albums:soundcloud:saved', items: new Array(40).fill(null), totalCount: 64 },
        ];
        expect(resolveSectionDisplayCount(sections[0])).toBe(168);
        expect(resolveAccordionExpandedId(undefined, sections)).toBe('albums:netease:saved');
        expect(toggleAccordionSectionId('albums:netease:saved', 'albums:bandcamp:collection')).toBe('albums:bandcamp:collection');
        expect(toggleAccordionSectionId('albums:bandcamp:collection', 'albums:bandcamp:collection')).toBeNull();
        expect(resolveAccordionExpandedId(null, sections)).toBeNull();
        expect(resolveAccordionExpandedId('albums:removed:saved', sections)).toBe('albums:netease:saved');

        // Scheme 3 (Carousel): expands section via "All N ›", closes detail before section on Back, and resets on tab/source switch.
        useAndroidUiStore.getState().setExpandedCarouselSectionId('albums:netease:saved');
        expect(resolveExpandedCarouselSection('albums:netease:saved', sections)?.id).toBe('albums:netease:saved');
        expect(resolveExpandedCarouselSection('albums:missing:saved', sections)).toBeNull();

        useAndroidUiStore.getState().setSelectedCollection({ id: 'a1', providerId: 'netease', type: 'album', name: 'Album 1' });
        expect(useAndroidUiStore.getState().closeTopOverlay('home')).toBe(true);
        expect(useAndroidUiStore.getState().selectedCollection).toBeNull();
        expect(useAndroidUiStore.getState().expandedCarouselSectionId).toBe('albums:netease:saved');

        expect(useAndroidUiStore.getState().closeTopOverlay('home')).toBe(true);
        expect(useAndroidUiStore.getState().expandedCarouselSectionId).toBeNull();

        useAndroidUiStore.getState().setExpandedCarouselSectionId('albums:bandcamp:collection');
        useAndroidUiStore.getState().setActiveTab('recommended');
        expect(useAndroidUiStore.getState().expandedCarouselSectionId).toBeNull();
    });

    it('aggregates Scheme 1 accordion bars strictly by platform (max 3 bars across 7+ multi-source sub-sections) and enforces safe mini-player clearance', () => {
        const makeSection = (
            id: string,
            providerId: 'netease' | 'bandcamp' | 'soundcloud',
            providerLabel: string,
            title: string,
            count: number,
        ) => ({
            id,
            providerId,
            providerLabel,
            providerMark: { letter: providerLabel[0], color: '#ff5500' },
            title,
            items: Array.from({ length: count }, (_, idx) => ({
                collection: { id: `${id}-${idx}`, providerId, type: 'album' as const, name: `${title} #${idx}` },
                providerId,
                providerLabel,
                providerMark: { letter: providerLabel[0], color: '#ff5500' },
                subtitle: '',
            })),
            totalCount: count,
            isLoading: false,
            needsSignIn: false,
            signedIn: true,
            error: false,
        });

        const sections = [
            makeSection('rec:netease:recommended', 'netease', '网易云', '推荐内容', 18),
            makeSection('rec:bandcamp:music-feed', 'bandcamp', 'Bandcamp', 'Music Feed', 12),
            makeSection('rec:bandcamp:discover', 'bandcamp', 'Bandcamp', 'Bandcamp Discover', 24),
            makeSection('rec:soundcloud:mix', 'soundcloud', 'SoundCloud', 'Mix', 6),
            makeSection('rec:soundcloud:albums', 'soundcloud', 'SoundCloud', 'Albums for you', 8),
            makeSection('rec:soundcloud:discoveries', 'soundcloud', 'SoundCloud', 'Your discoveries', 5),
            makeSection('rec:soundcloud:more', 'soundcloud', 'SoundCloud', 'More of what you like', 10),
        ];

        const groups = groupStreamingSectionsByProvider(sections);
        // 7 sub-sections across 3 platforms collapse into strictly 3 top-level accordion bars.
        expect(groups).toHaveLength(3);
        expect(groups.map(g => g.providerId)).toEqual(['netease', 'bandcamp', 'soundcloud']);
        expect(groups.map(g => g.sections.length)).toEqual([1, 2, 4]);
        expect(groups.map(g => g.totalCount)).toEqual([18, 36, 29]);

        // Single-section platform bar preserves descriptive title; multi-section platform bars stay concise.
        expect(formatProviderAccordionHeading(groups[0])).toBe('网易云 · 推荐内容');
        expect(formatProviderAccordionHeading(groups[1])).toBe('Bandcamp');
        expect(formatProviderAccordionHeading(groups[2])).toBe('SoundCloud');

        // Sub-section titles inside an expanded platform strip redundant platform prefixes.
        expect(formatStreamingSubSectionTitle('Bandcamp', 'Bandcamp Discover')).toBe('Discover');
        expect(formatStreamingSubSectionTitle('SoundCloud', 'Mix')).toBe('Mix');

        // Platform-level accordion expansion switches between platforms cleanly.
        expect(resolveAccordionExpandedId(undefined, groups)).toBe('netease');
        expect(toggleAccordionSectionId('netease', 'soundcloud')).toBe('soundcloud');
        expect(resolveAccordionExpandedId('soundcloud', groups)).toBe('soundcloud');

        // Unified scroll bottom padding keeps the last row clear of the mini-player and the 44px phone nav.
        expect(computeStreamingBottomPadding({ hasMiniPlayer: true, useLeftRail: false }))
            .toBe('calc(var(--folia-safe-bottom) + 118px)');
        expect(computeStreamingBottomPadding({ hasMiniPlayer: false, useLeftRail: false }))
            .toBe('calc(var(--folia-safe-bottom) + 58px)');
        expect(computeStreamingBottomPadding({ hasMiniPlayer: true, useLeftRail: true }))
            .toBe('calc(var(--folia-safe-bottom) + 80px)');
        expect(computeStreamingBottomPadding({ hasMiniPlayer: false, useLeftRail: true }))
            .toBe('calc(var(--folia-safe-bottom) + 28px)');
    });

    it('carries user avatarUrl onto platform accordion headers and resolves Bandcamp 00 photos untouched', () => {
        const groups = groupStreamingSectionsByProvider([
            {
                id: 'albums:bandcamp:collection',
                providerId: 'bandcamp',
                providerLabel: 'Bandcamp',
                providerMark: { letter: 'B', color: '#1da0c3' },
                providerAvatarUrl: 'http://f4.bcbits.com/img/0024936616_41.jpg',
                title: '已购 Collection',
                items: [],
                totalCount: 12,
                isLoading: false,
                needsSignIn: false,
                signedIn: true,
                error: false,
            },
            {
                id: 'albums:bandcamp:wishlist',
                providerId: 'bandcamp',
                providerLabel: 'Bandcamp',
                providerMark: { letter: 'B', color: '#1da0c3' },
                title: '心愿单 Wishlist',
                items: [],
                totalCount: 8,
                isLoading: false,
                needsSignIn: false,
                signedIn: true,
                error: false,
            },
        ]);
        expect(groups).toHaveLength(1);
        expect(groups[0].providerAvatarUrl).toBe('http://f4.bcbits.com/img/0024936616_41.jpg');
        expect(resolveStreamingProviderAvatarSrc(groups[0].providerAvatarUrl)).toBe('https://f4.bcbits.com/img/0024936616_41.jpg');
        expect(resolveStreamingProviderAvatarSrc('')).toBe('');
    });

    it('tucks fullscreen track info into the top-left corner when HUD hides and enlarges it on tablets without shifting expanded HUD', () => {
        // Expanded HUD preserves original positioning across all form factors.
        const phoneVisible = resolveFullscreenTrackInfoLayout({ isTablet: false, isPhoneLandscape: false, hudVisible: true });
        const phoneHidden = resolveFullscreenTrackInfoLayout({ isTablet: false, isPhoneLandscape: false, hudVisible: false });
        const tabletVisible = resolveFullscreenTrackInfoLayout({ isTablet: true, isPhoneLandscape: false, hudVisible: true });
        const tabletHidden = resolveFullscreenTrackInfoLayout({ isTablet: true, isPhoneLandscape: false, hudVisible: false });

        expect(phoneVisible.translateX).toBe(0);
        expect(phoneVisible.translateY).toBe(0);
        expect(tabletVisible.translateX).toBe(0);
        expect(tabletVisible.translateY).toBe(0);

        // Hidden HUD shifts left into the vacated top-left corner on both phone and tablet.
        expect(phoneHidden.translateX).toBeLessThanOrEqual(-54);
        expect(phoneHidden.translateY).toBeLessThan(0);
        expect(tabletHidden.translateX).toBeLessThanOrEqual(-50);

        // Tablet hidden HUD enlarges cover and typography noticeably compared to both tablet-visible and phone-hidden.
        expect(tabletHidden.coverSizePx).toBeGreaterThan(tabletVisible.coverSizePx);
        expect(tabletHidden.coverSizePx).toBeGreaterThan(phoneHidden.coverSizePx);
        expect(tabletHidden.titleClass).toContain('22px');
        expect(tabletHidden.artistClass).toContain('16px');
    });

    it('accumulates >100 albums across pages in mergeProviderAlbumPage while preserving total and deduplicating overlaps', () => {
        const makeAlbums = (start: number, count: number) => Array.from({ length: count }, (_, idx) => ({
            id: `al-${start + idx}`,
            providerId: 'netease' as const,
            type: 'album' as const,
            name: `Album ${start + idx}`,
        }));

        const ownerKey = 'netease:1001:0';
        const state1 = mergeProviderAlbumPage(undefined, ownerKey, {
            items: makeAlbums(1, 60),
            total: 168,
            hasMore: true,
            nextOffset: 60,
        }, false);
        expect(state1.albums).toHaveLength(60);
        expect(state1.total).toBe(168);
        expect(state1.hasMore).toBe(true);
        expect(state1.nextOffset).toBe(60);

        // Page 2 omits total and repeats 1 item from page 1.
        const state2 = mergeProviderAlbumPage(state1, ownerKey, {
            items: [...makeAlbums(60, 1), ...makeAlbums(61, 60)],
            hasMore: true,
            nextOffset: 120,
        }, true);
        expect(state2.albums).toHaveLength(120);
        expect(state2.total).toBe(168);
        expect(state2.hasMore).toBe(true);
        expect(state2.nextOffset).toBe(120);

        // Page 3 finishes all 168 albums.
        const state3 = mergeProviderAlbumPage(state2, ownerKey, {
            items: makeAlbums(121, 48),
            hasMore: false,
            nextOffset: 168,
        }, true);
        expect(state3.albums).toHaveLength(168);
        expect(state3.total).toBe(168);
        expect(state3.hasMore).toBe(false);
        expect(state3.nextOffset).toBe(168);
    });

    it('keeps hasMore true on empty or fully-deduplicated pages when nextOffset advances and closes on stalled cursor', () => {
        const makeAlbum = (id: string) => ({
            id,
            providerId: 'kugou' as const,
            type: 'album' as const,
            name: `Album ${id}`,
        });
        const ownerKey = 'kugou:2002:0';

        // Empty filtered page with advancing nextOffset and omitted total.
        const state1 = mergeProviderAlbumPage(undefined, ownerKey, {
            items: [],
            hasMore: true,
            nextOffset: 500,
        }, false);
        expect(state1.albums).toEqual([]);
        expect(state1.total).toBeUndefined();
        expect(state1.hasMore).toBe(true);
        expect(state1.nextOffset).toBe(500);

        // Next page brings real albums.
        const state2 = mergeProviderAlbumPage(state1, ownerKey, {
            items: [makeAlbum('a1')],
            hasMore: true,
            nextOffset: 550,
        }, true);
        expect(state2.albums.map(item => item.id)).toEqual(['a1']);
        expect(state2.total).toBeUndefined();
        expect(state2.hasMore).toBe(true);
        expect(state2.nextOffset).toBe(550);

        // Fully deduplicated page whose cursor still advances keeps hasMore true.
        const state3 = mergeProviderAlbumPage(state2, ownerKey, {
            items: [makeAlbum('a1')],
            hasMore: true,
            nextOffset: 600,
        }, true);
        expect(state3.albums.map(item => item.id)).toEqual(['a1']);
        expect(state3.hasMore).toBe(true);
        expect(state3.nextOffset).toBe(600);

        // Empty page with stalled cursor closes hasMore to prevent infinite loops.
        const state4 = mergeProviderAlbumPage(state3, ownerKey, {
            items: [],
            hasMore: true,
            nextOffset: 600,
        }, true);
        expect(state4.hasMore).toBe(false);
        expect(state4.nextOffset).toBe(600);
    });
});

describe('createAndroidSourceProxyClient', () => {
    const originalWindow = (globalThis as { window?: unknown }).window;
    const originalLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
    let storage: Storage;

    beforeEach(() => {
        storage = createMemoryStorage();
        const sessionStorage = createMemoryStorage();
        (globalThis as { localStorage?: Storage }).localStorage = storage;
        (globalThis as unknown as { window?: Record<string, unknown> }).window = {
            localStorage: storage,
            sessionStorage,
        };
    });

    afterEach(() => {
        resetPreviewSourceProxyAuth();
        (globalThis as { window?: unknown }).window = originalWindow;
        (globalThis as { localStorage?: unknown }).localStorage = originalLocalStorage;
        vi.restoreAllMocks();
    });

    it('delegates to native Capacitor FoliaAndroid plugin when running in native APK', async () => {
        const nativePlugin = {
            sourceHttpRequest: vi.fn(async () => ({
                ok: true,
                status: 200,
                statusText: 'OK',
                bodyText: '{"ok":true}',
                durationMs: 12,
            })),
            getSourceAuthStatus: vi.fn(async () => ({
                sourceId: 'bandcamp',
                hasCookie: true,
                updatedAt: 1730000000000,
            })),
            saveSourceCookie: vi.fn(async () => ({
                sourceId: 'bandcamp',
                hasCookie: true,
                updatedAt: 1730000001000,
            })),
            clearSourceAuth: vi.fn(async () => ({
                sourceId: 'bandcamp',
                hasCookie: false,
                updatedAt: null,
            })),
            openSourceWebLogin: vi.fn(async () => ({
                sourceId: 'bandcamp',
                status: 'authenticated' as const,
                hasCookie: true,
                updatedAt: 1730000002000,
            })),
        };
        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: nativePlugin },
        };

        const client = createAndroidSourceProxyClient('bandcamp');
        const res = await client.request({ url: 'https://bandcamp.com/api/fan/2/collection_summary' });
        expect(res.ok).toBe(true);
        expect(nativePlugin.sourceHttpRequest).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 'bandcamp' }));

        const loginRes = await client.openWebLogin();
        expect(loginRes.status).toBe('authenticated');
        expect(loginRes.hasCookie).toBe(true);
    });

    it('never persists raw cookies into localStorage in browser preview fallback', async () => {
        const client = createAndroidSourceProxyClient('bandcamp');
        const saved = await client.saveCookie('identity=preview_secret_token_xyz');
        expect(saved.hasCookie).toBe(true);

        // Verify localStorage contains zero trace of the secret cookie
        for (let i = 0; i < storage.length; i += 1) {
            const key = storage.key(i);
            const value = key ? storage.getItem(key) ?? '' : '';
            expect(value).not.toContain('preview_secret_token_xyz');
        }

        const cleared = await client.clearAuth();
        expect(cleared.hasCookie).toBe(false);
    });

    it('forwards optional initialUrl to native openSourceWebLogin for verification link completion', async () => {
        const openSourceWebLogin = vi.fn(async () => ({
            sourceId: 'bandcamp',
            status: 'authenticated' as const,
            hasCookie: true,
            updatedAt: 1730000003000,
        }));
        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: { openSourceWebLogin } },
        };

        const client = createAndroidSourceProxyClient('bandcamp');
        const verifyUrl = 'https://bandcamp.com/login_verify?token=abc999';
        const res = await client.openWebLogin(verifyUrl);
        expect(res.status).toBe('authenticated');
        expect(openSourceWebLogin).toHaveBeenCalledWith({
            sourceId: 'bandcamp',
            initialUrl: verifyUrl,
        });
    });

    it('supports SoundCloud browser-locked OAuth default mode, explicit WebView fallback, and no_browser_available recovery payload', async () => {
        const openSourceWebLogin = vi.fn()
            .mockResolvedValueOnce({
                sourceId: 'soundcloud',
                status: 'failed' as const,
                hasCookie: false,
                updatedAt: null,
                errorCode: 'no_browser_available',
                browserPackage: null,
                url: 'https://secure.soundcloud.com/authorize?client_id=test&state=xyz',
            })
            .mockResolvedValueOnce({
                sourceId: 'soundcloud',
                status: 'authenticated' as const,
                hasCookie: true,
                updatedAt: 1730000004000,
            });
        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: { openSourceWebLogin } },
        };

        const client = createAndroidSourceProxyClient('soundcloud');
        const oauthAttempt = await client.openWebLogin();
        expect(openSourceWebLogin).toHaveBeenNthCalledWith(1, { sourceId: 'soundcloud' });
        expect(oauthAttempt.status).toBe('failed');
        expect(oauthAttempt.errorCode).toBe('no_browser_available');
        expect(oauthAttempt.browserPackage).toBeNull();
        expect(oauthAttempt.url).toBe('https://secure.soundcloud.com/authorize?client_id=test&state=xyz');

        const webViewFallback = await client.openWebLogin(undefined, { preferEmbeddedWebView: true });
        expect(openSourceWebLogin).toHaveBeenNthCalledWith(2, {
            sourceId: 'soundcloud',
            preferEmbeddedWebView: true,
        });
        expect(webViewFallback.status).toBe('authenticated');
    });
});

describe('Android external browser login, verification link recognition, and CORS cover proxy', () => {
    const originalWindow = (globalThis as { window?: unknown }).window;

    afterEach(() => {
        (globalThis as { window?: unknown }).window = originalWindow;
        vi.restoreAllMocks();
    });

    it('recognizes whitelisted Bandcamp/SoundCloud verification URLs and clipboard cookies safely', () => {
        expect(getExternalSourceLoginUrl('bandcamp')).toBe('https://bandcamp.com/login');
        expect(getExternalSourceLoginUrl('soundcloud')).toBe('https://soundcloud.com/signin');

        expect(isWhitelistedVerificationUrl('bandcamp', 'https://bandcamp.com/login_verify?token=abc')).toBe(true);
        expect(isWhitelistedVerificationUrl('bandcamp', 'https://artist.bandcamp.com/login_verify?token=abc')).toBe(true);
        expect(isWhitelistedVerificationUrl('bandcamp', 'https://evilbandcamp.com/login_verify')).toBe(false);
        expect(isWhitelistedVerificationUrl('bandcamp', 'http://bandcamp.com/login_verify')).toBe(false);
        expect(isWhitelistedVerificationUrl('soundcloud', 'https://secure.soundcloud.com/verify?code=123')).toBe(true);

        expect(
            extractSourceVerificationUrl('Click here: https://bandcamp.com/login_verify?token=xyz123.', 'bandcamp'),
        ).toBe('https://bandcamp.com/login_verify?token=xyz123');

        expect(
            recognizeClipboardAuthText('Verify: https://bandcamp.com/login_verify?token=xyz123', 'bandcamp'),
        ).toEqual({
            kind: 'verification-url',
            url: 'https://bandcamp.com/login_verify?token=xyz123',
        });
        expect(
            recognizeClipboardAuthText('identity=7%09secret_token_999', 'bandcamp'),
        ).toEqual({
            kind: 'cookie',
            cookie: 'identity=7%09secret_token_999',
        });
        expect(
            recognizeClipboardAuthText('2-299999-bare_oauth_token_abc', 'soundcloud'),
        ).toEqual({
            kind: 'cookie',
            cookie: '2-299999-bare_oauth_token_abc',
        });
        expect(
            recognizeClipboardAuthText('https://example.com/not-a-source', 'bandcamp'),
        ).toEqual({ kind: 'none' });
    });

    it('routes external browser login and official companion app actions through native plugin on Android', async () => {
        const openExternalUrl = vi.fn(async () => undefined);
        const getSourceExternalApps = vi.fn(async () => ({
            bandcamp: {
                sourceId: 'bandcamp',
                packageName: 'com.bandcamp.android',
                loginUrl: 'https://bandcamp.com/login',
                installed: true,
            },
            soundcloud: {
                sourceId: 'soundcloud',
                packageName: 'com.soundcloud.android',
                loginUrl: 'https://soundcloud.com/signin',
                installed: false,
            },
        }));
        const openOfficialSourceApp = vi.fn(async () => ({
            launched: true,
            installed: true,
            packageName: 'com.bandcamp.android',
        }));

        (globalThis as unknown as { window?: Record<string, unknown> }).window = {
            Capacitor: {
                isNativePlatform: () => true,
                getPlatform: () => 'android',
                Plugins: {
                    FoliaAndroid: {
                        openExternalUrl,
                        getSourceExternalApps,
                        openOfficialSourceApp,
                    },
                },
            },
        };

        expect(await openExternalSourceLogin('soundcloud')).toBe(true);
        expect(openExternalUrl).toHaveBeenCalledWith({ url: 'https://soundcloud.com/signin' });

        const apps = await queryInstalledOfficialSourceApps();
        expect(apps.bandcamp?.installed).toBe(true);
        expect(apps.soundcloud?.installed).toBe(false);

        const launched = await launchOfficialSourceApp('bandcamp');
        expect(launched.launched).toBe(true);
        expect(openOfficialSourceApp).toHaveBeenCalledWith({ sourceId: 'bandcamp' });
    });

    it('surfaces structured no_browser_available result from openExternalSourceLoginDetailed without silent fallback', async () => {
        const openExternalUrl = vi.fn(async () => ({
            launched: false,
            mode: 'none' as const,
            browserPackage: null,
            errorCode: 'no_browser_available',
            url: 'https://soundcloud.com/signin',
        }));
        (globalThis as unknown as { window?: Record<string, unknown> }).window = {
            Capacitor: {
                isNativePlatform: () => true,
                getPlatform: () => 'android',
                Plugins: { FoliaAndroid: { openExternalUrl } },
            },
        };

        const result = await openExternalSourceLoginDetailed('soundcloud');
        expect(openExternalUrl).toHaveBeenCalledWith({ url: 'https://soundcloud.com/signin' });
        expect(result).toEqual({
            launched: false,
            mode: 'none',
            browserPackage: null,
            errorCode: 'no_browser_available',
            url: 'https://soundcloud.com/signin',
        });
        expect(await openExternalSourceLogin('soundcloud')).toBe(false);
    });

    it('rewrites Bandcamp and SoundCloud cover URLs through /api/lyric-proxy for CORS color extraction', () => {
        (globalThis as unknown as { window?: Record<string, unknown> }).window = {};
        const undoBc = registerCoverUrlRule({
            provider: 'bandcamp',
            sized: () => null,
            identity: () => null,
            original: () => null,
            requestedSize: () => undefined,
            proxiedOnWeb: url => url.hostname.endsWith('.bcbits.com'),
        });
        const undoSc = registerCoverUrlRule({
            provider: 'soundcloud',
            sized: () => null,
            identity: () => null,
            original: () => null,
            requestedSize: () => undefined,
            proxiedOnWeb: url => url.hostname.endsWith('.sndcdn.com'),
        });
        try {
            const bcCover = 'https://f4.bcbits.com/img/a3988070114_9.jpg';
            const scCover = 'https://i1.sndcdn.com/artworks-0001-t300x300.jpg';
            expect(resolveCorsSafeImageUrl(bcCover)).toBe(`/api/lyric-proxy?url=${encodeURIComponent(bcCover)}`);
            expect(resolveCorsSafeImageUrl(scCover)).toBe(`/api/lyric-proxy?url=${encodeURIComponent(scCover)}`);
            expect(resolveCorsSafeImageUrl('blob:https://localhost/abc')).toBe('blob:https://localhost/abc');
            expect(resolveCorsSafeImageUrl('https://cdn.example.com/public.jpg')).toBe('https://cdn.example.com/public.jpg');
        } finally {
            undoBc();
            undoSc();
        }
    });
});
