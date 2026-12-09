import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ANDROID_STREAMING_MENU_EXPANDED_STORAGE_KEY,
    ANDROID_STREAMING_SOURCES_STORAGE_KEY,
    resolveEffectiveStreamingSubTab,
    resolveSelectedStreamingSources,
    useAndroidUiStore,
} from '../../../src/components/android/androidUiStore';
import { formatStreamingSectionHeading } from '../../../src/components/android/AndroidHomeSections';
import { resolveProviderPlaylistCollections } from '../../../src/components/android/useAndroidStreamingFeeds';
import {
    extractSourceVerificationUrl,
    getExternalSourceLoginUrl,
    isWhitelistedVerificationUrl,
    launchOfficialSourceApp,
    openExternalSourceLogin,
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
