import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccountReads } from '@/services/onlineMusic/account/accountRead';
import { registerOnlineMusicProvider, unregisterOnlineMusicProvider } from '@/services/onlineMusic/providerRegistry';
import { useOnlineProviderAccountStore } from '@/stores/useOnlineProviderAccountStore';
import { OnlineProviderError, type OnlineMusicProvider, type ProviderCollection, type ProviderUser } from '@/types/onlineMusic';
import {
    createSource as createBandcampSource,
    disposeSource as disposeBandcampSource,
    type BandcampSourceEnv,
    type BandcampTransport,
} from '../../../sources/bandcamp/core';
import {
    createSource as createSoundCloudSource,
    disposeSource as disposeSoundCloudSource,
    type SoundCloudProxyResponse,
    type SoundCloudSourceEnv,
    type SoundCloudTransport,
} from '../../../sources/soundcloud/core';

// Integration tests verifying Bandcamp and SoundCloud auth expiry (signInRanOut -> transport.clearAuth()),
// SoundCloud /me 401 vs client_id expiration handling, and offline cold-start account retention through accountRead.

const snapshotDisk = vi.hoisted(() => new Map<string, string>());

vi.mock('@/services/db', async (importOriginal) => ({
    ...(await importOriginal() as Record<string, unknown>),
    saveToCache: async (key: string, data: unknown) => {
        snapshotDisk.set(key, JSON.stringify(data));
    },
    getFromCache: async (key: string) => {
        const raw = snapshotDisk.get(key);
        return raw ? JSON.parse(raw) : null;
    },
    removeFromCache: async (key: string) => {
        snapshotDisk.delete(key);
    },
}));

const okJson = (body: unknown): SoundCloudProxyResponse => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    bodyText: JSON.stringify(body),
    contentType: 'application/json',
});

const okText = (bodyText: string, contentType = 'text/html'): SoundCloudProxyResponse => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    bodyText,
    contentType,
});

const createTestAccountReads = () => createAccountReads<number>({
    beginLikedRead: () => 1,
    applyLikedRead: () => ({ changed: false, alike: true }),
    forgetLikePresses: () => undefined,
    now: () => 1760000000000,
});

const seedSnapshot = (providerId: string, user: ProviderUser, collections: ProviderCollection[] = []): void => {
    snapshotDisk.set(`online_provider_${providerId}_user_home_snapshot`, JSON.stringify({
        version: 1,
        savedAt: 1759999000000,
        user,
        collections,
        likedSongIds: [],
    }));
};

const createBandcampEnv = (transport: BandcampTransport): BandcampSourceEnv => ({
    modId: 'bandcamp',
    text: (key, params) => ({ i18nKey: `folium-mod/bandcamp:${key}`, ...(params ? { params } : {}) }),
    translate: key => key,
    error: (code, message, details) => new OnlineProviderError(code, message, 'bandcamp', details),
    isPureMusicText: () => false,
    pageStore: () => ({ get: () => null, set: () => undefined, keys: () => [] }),
    transport,
});

const createSoundCloudEnv = (transport: SoundCloudTransport, store = new Map<string, string>()): SoundCloudSourceEnv => ({
    modId: 'soundcloud',
    text: (key, params) => ({ i18nKey: `folium-mod/soundcloud:${key}`, ...(params ? { params } : {}) }),
    translate: key => key,
    error: (code, message, details) => new OnlineProviderError(code, message, 'soundcloud', details),
    isPureMusicText: () => false,
    pageStore: () => ({
        get: key => store.get(key) ?? null,
        set: (key, value) => {
            if (value === null) {
                store.delete(key);
            } else {
                store.set(key, value);
            }
        },
        keys: () => Array.from(store.keys()),
    }),
    transport,
});

const registerAuthProvider = (
    id: string,
    authCap: NonNullable<ReturnType<typeof createBandcampSource>['capabilities']['auth@1']>,
): void => {
    const provider: OnlineMusicProvider = {
        id,
        displayName: id,
        getAvailability: () => ({ configured: true }),
        capabilities: {
            search: false,
            playback: true,
            lyrics: false,
            auth: true,
            userLibrary: true,
            playlists: true,
            albums: true,
            artists: false,
            recommendations: false,
            mutations: false,
            likes: false,
            wordByWordLyrics: false,
        },
        normalizeSong: raw => raw as never,
        auth: {
            getLoginStatus: () => authCap.getLoginStatus(),
            logout: () => authCap.logout(),
            showsKeptAccountAtStart: authCap.showsKeptAccountAtStart === true,
            signInRanOut: () => authCap.signInRanOut?.(),
        },
        library: {
            getUserPlaylists: async () => ({ items: [], hasMore: false, nextOffset: 0 }),
        },
    };
    registerOnlineMusicProvider(provider);
};

describe('Bandcamp and SoundCloud auth expiry and offline cold-start integration', () => {
    const registeredIds: string[] = [];

    beforeEach(() => {
        snapshotDisk.clear();
        useOnlineProviderAccountStore.setState({ accounts: {} });
    });

    afterEach(() => {
        for (const id of registeredIds.splice(0)) {
            unregisterOnlineMusicProvider(id);
        }
        disposeBandcampSource();
        disposeSoundCloudSource();
    });

    it('Bandcamp: clears native credentials via transport.clearAuth() and updates frontend account state when session expires (401)', async () => {
        let hasCookie = true;
        const initialUpdatedAt = 1_760_000_000_000;
        const clearAuth = vi.fn(async () => {
            hasCookie = false;
            return { hasCookie: false, updatedAt: null };
        });
        const transport: BandcampTransport = {
            request: vi.fn(async () => ({
                ok: false,
                status: 401,
                statusText: 'Unauthorized',
                bodyText: '',
            })),
            getAuthStatus: vi.fn(async () => ({ hasCookie, updatedAt: hasCookie ? initialUpdatedAt : null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth,
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie, updatedAt: null })),
        };

        const source = createBandcampSource(createBandcampEnv(transport));
        const authCap = source.capabilities['auth@1'];
        expect(authCap).toBeDefined();
        registerAuthProvider('bandcamp', authCap!);
        registeredIds.push('bandcamp');

        seedSnapshot('bandcamp', { id: '4242', nickname: 'Folia Fan' });

        const reads = createTestAccountReads();
        const outcome = await reads.read('bandcamp', 'start');

        expect(outcome).toBe('ran out');
        expect(clearAuth).toHaveBeenCalledTimes(1);
        expect(hasCookie).toBe(false);
        const state = useOnlineProviderAccountStore.getState().accounts.bandcamp;
        expect(state?.status).toBe('anonymous');
        expect(state?.user).toBeNull();
        expect(state?.error).toBe('auth-required');
        expect(snapshotDisk.has('online_provider_bandcamp_user_home_snapshot')).toBe(false);
    });

    it('Bandcamp: keeps persisted account on offline cold start without triggering logout or clearAuth()', async () => {
        const clearAuth = vi.fn(async () => ({ hasCookie: false, updatedAt: null }));
        const transport: BandcampTransport = {
            request: vi.fn(async () => ({
                ok: false,
                status: 0,
                statusText: '',
                bodyText: '',
                errorCode: 'network',
                errorMessage: 'Offline',
            })),
            getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth,
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: true, updatedAt: Date.now() })),
        };

        const source = createBandcampSource(createBandcampEnv(transport));
        const authCap = source.capabilities['auth@1'];
        expect(authCap?.showsKeptAccountAtStart).toBe(true);
        registerAuthProvider('bandcamp', authCap!);
        registeredIds.push('bandcamp');

        seedSnapshot('bandcamp', { id: '4242', nickname: 'Offline Fan' }, [
            { providerId: 'bandcamp', type: 'album', id: 'bc:a:1', name: 'Kept Album' },
        ]);

        const reads = createTestAccountReads();
        const outcome = await reads.read('bandcamp', 'start');

        expect(outcome).toBe('unknown');
        expect(clearAuth).not.toHaveBeenCalled();
        const state = useOnlineProviderAccountStore.getState().accounts.bandcamp;
        expect(state?.status).toBe('authenticated');
        expect(state?.user?.id).toBe('4242');
        expect(state?.collections).toHaveLength(1);
        expect(state?.freshness).toBe('error');
        expect(snapshotDisk.has('online_provider_bandcamp_user_home_snapshot')).toBe(true);
    });

    it('SoundCloud: triggers signInRanOut -> transport.clearAuth() when /me 401 confirms expired oauth_token', async () => {
        let hasCookie = true;
        const initialUpdatedAt = 1_760_000_000_000;
        const clearAuth = vi.fn(async () => {
            hasCookie = false;
            return { hasCookie: false, updatedAt: null };
        });
        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    return okText('<script src="https://a-v2.sndcdn.com/assets/app.js"></script>');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/app.js')) {
                    return okText('client_id:"HealthyClientIdToken1234567890ab"');
                }
                if (input.url.includes('/me')) {
                    return { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie, updatedAt: hasCookie ? initialUpdatedAt : null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth,
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie, updatedAt: null })),
        };

        const source = createSoundCloudSource(createSoundCloudEnv(transport));
        const authCap = source.capabilities['auth@1'];
        expect(authCap).toBeDefined();
        registerAuthProvider('soundcloud', authCap!);
        registeredIds.push('soundcloud');

        seedSnapshot('soundcloud', { id: '7001', nickname: 'SC Listener' });

        const reads = createTestAccountReads();
        const outcome = await reads.read('soundcloud', 'start');

        expect(outcome).toBe('ran out');
        expect(clearAuth).toHaveBeenCalledTimes(1);
        expect(hasCookie).toBe(false);
        const state = useOnlineProviderAccountStore.getState().accounts.soundcloud;
        expect(state?.status).toBe('anonymous');
        expect(state?.user).toBeNull();
        expect(state?.error).toBe('auth-required');
        expect(snapshotDisk.has('online_provider_soundcloud_user_home_snapshot')).toBe(false);
    });

    it('SoundCloud: refreshes stale client_id on /me 401 and keeps user signed in without calling clearAuth()', async () => {
        let bundleClientId = 'StaleClientIdToken11111111111111';
        const clearAuth = vi.fn(async () => ({ hasCookie: false, updatedAt: null }));
        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    return okText('<script src="https://a-v2.sndcdn.com/assets/app.js"></script>');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/app.js')) {
                    return okText(`client_id:"${bundleClientId}"`);
                }
                if (input.url.includes('/me')) {
                    const cid = new URL(input.url).searchParams.get('client_id');
                    if (cid === 'StaleClientIdToken11111111111111') {
                        bundleClientId = 'FreshClientIdToken22222222222222';
                        return { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
                    }
                    return okJson({ id: 7001, username: 'SC Listener' });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth,
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: true, updatedAt: Date.now() })),
        };

        const source = createSoundCloudSource(createSoundCloudEnv(transport));
        const authCap = source.capabilities['auth@1'];
        registerAuthProvider('soundcloud', authCap!);
        registeredIds.push('soundcloud');

        seedSnapshot('soundcloud', { id: '7001', nickname: 'SC Listener' });

        const reads = createTestAccountReads();
        const outcome = await reads.read('soundcloud', 'start');

        expect(outcome).toBe('read');
        expect(clearAuth).not.toHaveBeenCalled();
        const state = useOnlineProviderAccountStore.getState().accounts.soundcloud;
        expect(state?.status).toBe('authenticated');
        expect(state?.user?.id).toBe('7001');
        expect(state?.freshness).toBe('fresh');
    });

    it('SoundCloud: retains account when /me returns 401 and client_id refresh fails due to network error', async () => {
        const persistedStore = new Map<string, string>([
            ['client_id_cache', JSON.stringify({ value: 'StaleClientIdToken11111111111111', fetchedAt: Date.now() })],
        ]);
        const clearAuth = vi.fn(async () => ({ hasCookie: false, updatedAt: null }));
        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    return { ok: false, status: 503, statusText: 'Service Unavailable', bodyText: '' };
                }
                if (input.url.includes('/me')) {
                    return { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth,
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: true, updatedAt: Date.now() })),
        };

        const source = createSoundCloudSource(createSoundCloudEnv(transport, persistedStore));
        const authCap = source.capabilities['auth@1'];
        registerAuthProvider('soundcloud', authCap!);
        registeredIds.push('soundcloud');

        seedSnapshot('soundcloud', { id: '7001', nickname: 'SC Listener' });

        const reads = createTestAccountReads();
        const outcome = await reads.read('soundcloud', 'start');

        expect(outcome).toBe('unknown');
        expect(clearAuth).not.toHaveBeenCalled();
        const state = useOnlineProviderAccountStore.getState().accounts.soundcloud;
        expect(state?.status).toBe('authenticated');
        expect(state?.user?.id).toBe('7001');
        expect(state?.freshness).toBe('error');
        expect(snapshotDisk.has('online_provider_soundcloud_user_home_snapshot')).toBe(true);
    });

    it('SoundCloud: keeps persisted account on offline cold start without triggering logout or clearAuth()', async () => {
        const clearAuth = vi.fn(async () => ({ hasCookie: false, updatedAt: null }));
        const transport: SoundCloudTransport = {
            request: vi.fn(async () => ({
                ok: false,
                status: 0,
                statusText: '',
                bodyText: '',
                errorCode: 'network',
                errorMessage: 'Offline',
            })),
            getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth,
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: true, updatedAt: Date.now() })),
        };

        const source = createSoundCloudSource(createSoundCloudEnv(transport));
        const authCap = source.capabilities['auth@1'];
        expect(authCap?.showsKeptAccountAtStart).toBe(true);
        registerAuthProvider('soundcloud', authCap!);
        registeredIds.push('soundcloud');

        seedSnapshot('soundcloud', { id: '7001', nickname: 'Offline SC Listener' }, [
            { providerId: 'soundcloud', type: 'playlist', id: 'sc:p:1', name: 'Kept Playlist' },
        ]);

        const reads = createTestAccountReads();
        const outcome = await reads.read('soundcloud', 'start');

        expect(outcome).toBe('unknown');
        expect(clearAuth).not.toHaveBeenCalled();
        const state = useOnlineProviderAccountStore.getState().accounts.soundcloud;
        expect(state?.status).toBe('authenticated');
        expect(state?.user?.id).toBe('7001');
        expect(state?.collections).toHaveLength(1);
        expect(state?.freshness).toBe('error');
        expect(snapshotDisk.has('online_provider_soundcloud_user_home_snapshot')).toBe(true);
    });

    it('Bandcamp: retains account and skips clearAuth() on HTTP 403/200 Fastly challenge HTML and HTTP 200 truncated JSON', async () => {
        const fastlyHtml = '<!DOCTYPE html><html><head><script src="/_fs-ch-123/script.js"></script></head><body>client-challenge</body></html>';
        const responses = [
            { ok: false, status: 403, statusText: 'Forbidden', bodyText: fastlyHtml, contentType: 'text/html' },
            { ok: true, status: 200, statusText: 'OK', bodyText: fastlyHtml, contentType: 'text/html' },
            { ok: true, status: 200, statusText: 'OK', bodyText: '{"collection_summary":{"fan_id":4242', contentType: 'application/json' },
        ];

        for (const response of responses) {
            snapshotDisk.clear();
            useOnlineProviderAccountStore.setState({ accounts: {} });
            disposeBandcampSource();
            unregisterOnlineMusicProvider('bandcamp');

            const clearAuth = vi.fn(async () => ({ hasCookie: false, updatedAt: null }));
            const transport: BandcampTransport = {
                request: vi.fn(async () => response),
                getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: 1_760_000_000_000 })),
                saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
                clearAuth,
                openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: true, updatedAt: Date.now() })),
            };

            const source = createBandcampSource(createBandcampEnv(transport));
            const authCap = source.capabilities['auth@1']!;
            registerAuthProvider('bandcamp', authCap);
            if (!registeredIds.includes('bandcamp')) registeredIds.push('bandcamp');

            seedSnapshot('bandcamp', { id: '4242', nickname: 'Folia Fan' }, [
                { providerId: 'bandcamp', type: 'album', id: 'bc:a:1', name: 'Kept Album' },
            ]);

            await expect(authCap.getLoginStatus()).rejects.toMatchObject({ code: 'network' });

            const reads = createTestAccountReads();
            const outcome = await reads.read('bandcamp', 'start');

            expect(outcome).toBe('unknown');
            expect(clearAuth).not.toHaveBeenCalled();
            const state = useOnlineProviderAccountStore.getState().accounts.bandcamp;
            expect(state?.status).toBe('authenticated');
            expect(state?.user?.id).toBe('4242');
            expect(state?.collections).toHaveLength(1);
            expect(state?.freshness).toBe('error');
            expect(snapshotDisk.has('online_provider_bandcamp_user_home_snapshot')).toBe(true);
        }
    });

    it('Bandcamp: treats HTTP 403 explicit JSON auth error as expired and clears credentials', async () => {
        let hasCookie = true;
        const clearAuth = vi.fn(async () => {
            hasCookie = false;
            return { hasCookie: false, updatedAt: null };
        });
        const transport: BandcampTransport = {
            request: vi.fn(async () => ({
                ok: false,
                status: 403,
                statusText: 'Forbidden',
                bodyText: JSON.stringify({ error: true, error_message: 'not logged in' }),
                contentType: 'application/json',
            })),
            getAuthStatus: vi.fn(async () => ({ hasCookie, updatedAt: hasCookie ? 1_760_000_000_000 : null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth,
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie, updatedAt: null })),
        };

        const source = createBandcampSource(createBandcampEnv(transport));
        registerAuthProvider('bandcamp', source.capabilities['auth@1']!);
        registeredIds.push('bandcamp');
        seedSnapshot('bandcamp', { id: '4242', nickname: 'Folia Fan' });

        const reads = createTestAccountReads();
        const outcome = await reads.read('bandcamp', 'start');

        expect(outcome).toBe('ran out');
        expect(clearAuth).toHaveBeenCalledTimes(1);
        expect(snapshotDisk.has('online_provider_bandcamp_user_home_snapshot')).toBe(false);
    });

    it('SoundCloud: retains account and skips clearAuth() on HTTP 200 captive-portal HTML and HTTP 403 non-JSON WAF refusal', async () => {
        const responses: SoundCloudProxyResponse[] = [
            okText('<!DOCTYPE html><html><body>Wi-Fi Captive Portal Login</body></html>', 'text/html'),
            { ok: true, status: 200, statusText: 'OK', bodyText: '{"id":7001,"username":', contentType: 'application/json' },
            { ok: false, status: 403, statusText: 'Forbidden', bodyText: '<html><body>WAF Blocked</body></html>', contentType: 'text/html' },
            { ok: false, status: 403, statusText: 'Forbidden', bodyText: 'Access Denied', contentType: 'text/plain' },
        ];

        for (const meResponse of responses) {
            snapshotDisk.clear();
            useOnlineProviderAccountStore.setState({ accounts: {} });
            disposeSoundCloudSource();
            unregisterOnlineMusicProvider('soundcloud');

            const clearAuth = vi.fn(async () => ({ hasCookie: false, updatedAt: null }));
            const transport: SoundCloudTransport = {
                request: vi.fn(async (input) => {
                    if (input.url === 'https://soundcloud.com/') {
                        return okText('<script src="https://a-v2.sndcdn.com/assets/app.js"></script>');
                    }
                    if (input.url.includes('a-v2.sndcdn.com/assets/app.js')) {
                        return okText('client_id:"HealthyClientIdToken1234567890ab"');
                    }
                    if (input.url.includes('/me')) {
                        return meResponse;
                    }
                    return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
                }),
                getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: 1_760_000_000_000 })),
                saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
                clearAuth,
                openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: true, updatedAt: Date.now() })),
            };

            const source = createSoundCloudSource(createSoundCloudEnv(transport));
            const authCap = source.capabilities['auth@1']!;
            registerAuthProvider('soundcloud', authCap);
            if (!registeredIds.includes('soundcloud')) registeredIds.push('soundcloud');

            seedSnapshot('soundcloud', { id: '7001', nickname: 'SC Listener' }, [
                { providerId: 'soundcloud', type: 'playlist', id: 'sc:p:1', name: 'Kept Playlist' },
            ]);

            await expect(authCap.getLoginStatus()).rejects.toMatchObject({ code: 'network' });

            const reads = createTestAccountReads();
            const outcome = await reads.read('soundcloud', 'start');

            expect(outcome).toBe('unknown');
            expect(clearAuth).not.toHaveBeenCalled();
            const state = useOnlineProviderAccountStore.getState().accounts.soundcloud;
            expect(state?.status).toBe('authenticated');
            expect(state?.user?.id).toBe('7001');
            expect(state?.collections).toHaveLength(1);
            expect(state?.freshness).toBe('error');
            expect(snapshotDisk.has('online_provider_soundcloud_user_home_snapshot')).toBe(true);
        }
    });

    it('SoundCloud: preserves existing playlists and disk snapshot in accountRead when /me/library/all returns 500', async () => {
        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    return okText('<script src="https://a-v2.sndcdn.com/assets/app.js"></script>');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/app.js')) {
                    return okText('client_id:"HealthyClientIdToken1234567890ab"');
                }
                if (input.url.includes('/me/library/all')) {
                    return { ok: false, status: 500, statusText: 'Internal Server Error', bodyText: '' };
                }
                if (input.url.includes('/users/7001/track_likes')) {
                    return okJson({ collection: [], next_href: null });
                }
                if (input.url.includes('/me')) {
                    return okJson({ id: 7001, username: 'SC Listener' });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: 1_760_000_000_000 })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: true, updatedAt: Date.now() })),
        };

        const source = createSoundCloudSource(createSoundCloudEnv(transport));
        const authCap = source.capabilities['auth@1']!;
        const libraryCap = source.capabilities['library@1']!;
        const provider: OnlineMusicProvider = {
            id: 'soundcloud',
            displayName: 'soundcloud',
            getAvailability: () => ({ configured: true }),
            capabilities: {
                search: false,
                playback: true,
                lyrics: false,
                auth: true,
                userLibrary: true,
                playlists: true,
                albums: true,
                artists: false,
                recommendations: false,
                mutations: false,
                likes: false,
                wordByWordLyrics: false,
            },
            normalizeSong: raw => raw as never,
            auth: {
                getLoginStatus: () => authCap.getLoginStatus(),
                logout: () => authCap.logout(),
                showsKeptAccountAtStart: true,
                signInRanOut: () => authCap.signInRanOut?.(),
            },
            library: {
                getUserPlaylists: (userId, limit, offset) => libraryCap.getUserPlaylists(String(userId), limit ?? 50, offset ?? 0) as never,
            },
        };
        registerOnlineMusicProvider(provider);
        registeredIds.push('soundcloud');

        const keptPlaylist: ProviderCollection = {
            providerId: 'soundcloud',
            type: 'playlist',
            id: 'sc:p:1',
            name: 'Kept Playlist',
        };
        seedSnapshot('soundcloud', { id: '7001', nickname: 'SC Listener' }, [keptPlaylist]);

        const reads = createTestAccountReads();
        const outcome = await reads.read('soundcloud', 'start');

        expect(outcome).toBe('not read');
        const stateAfterRead = useOnlineProviderAccountStore.getState().accounts.soundcloud;
        expect(stateAfterRead?.status).toBe('authenticated');
        expect(stateAfterRead?.collections).toEqual([keptPlaylist]);
        expect(stateAfterRead?.freshness).toBe('error');
        const diskSnapshot = JSON.parse(snapshotDisk.get('online_provider_soundcloud_user_home_snapshot')!);
        expect(diskSnapshot.collections).toEqual([keptPlaylist]);

        await expect(reads.readPlaylists('soundcloud')).rejects.toMatchObject({ code: 'network' });
        const stateAfterRefresh = useOnlineProviderAccountStore.getState().accounts.soundcloud;
        expect(stateAfterRefresh?.collections).toEqual([keptPlaylist]);
        expect(stateAfterRefresh?.freshness).toBe('error');
    });

    it('SoundCloud: clears frontend account state and disk snapshot via signInRanOut when native clears cookie and sync readAccount runs', async () => {
        let hasCookie = false;
        const clearAuth = vi.fn(async () => ({ hasCookie: false, updatedAt: null }));
        const transport: SoundCloudTransport = {
            request: vi.fn(async () => ({ ok: false, status: 401, statusText: 'Unauthorized', bodyText: '{}' })),
            getAuthStatus: vi.fn(async () => ({ hasCookie, updatedAt: null })),
            saveCookie: vi.fn(async () => {
                hasCookie = true;
                return { hasCookie: true, updatedAt: Date.now() };
            }),
            clearAuth,
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSoundCloudSource(createSoundCloudEnv(transport));
        registerAuthProvider('soundcloud', source.capabilities['auth@1']!);
        registeredIds.push('soundcloud');

        seedSnapshot('soundcloud', { id: '7001', nickname: 'SC Listener' });
        useOnlineProviderAccountStore.getState().updateAccount('soundcloud', {
            status: 'authenticated',
            user: { id: '7001', nickname: 'SC Listener' },
            hydration: 'ready',
            freshness: 'fresh',
        });

        const reads = createTestAccountReads();
        const outcome = await reads.read('soundcloud', 'sync');

        expect(outcome).toBe('ran out');
        const state = useOnlineProviderAccountStore.getState().accounts.soundcloud;
        expect(state?.status).toBe('anonymous');
        expect(state?.user).toBeNull();
        expect(state?.error).toBe('auth-required');
        expect(snapshotDisk.has('online_provider_soundcloud_user_home_snapshot')).toBe(false);
    });
});
