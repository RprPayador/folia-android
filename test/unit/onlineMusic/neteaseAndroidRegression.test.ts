import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    httpErrorStatusOf,
    isNeteaseNetworkFailure,
    neteaseApi,
    NeteaseLoginHttpError,
    requestNeteaseRoute,
} from '../../../sources/netease/core/netease';
import { setNeteaseEnv, type NeteaseWebEnv } from '../../../sources/netease/core/neteaseEnv';
import { createNeteaseSource } from '../../../sources/netease/core/neteaseProvider';
import { loadAllFavoriteAlbums } from '@/library/core/home/online/onlineHomeFeeds.service';
import { isAndroidRuntime, resolveAndroidNativeSourceApiBase } from '@/platform/runtime';
import type { ProviderCollection } from '@/types/onlineMusic';

// test/unit/onlineMusic/neteaseAndroidRegression.test.ts
// Regression suite for scoped Android NetEase chains:
// 1) login expiry & error reporting, 2) pagination / lazy loading,
// 3) audio URL expiry / failure fallback, 4) cache eviction on transient failure.

describe('NetEase Android scoped backend regression chains', () => {
    let memoryStore: Map<string, string>;

    const configureNeteaseEnv = (web?: NeteaseWebEnv) => {
        setNeteaseEnv({
            modId: 'netease',
            call: async () => undefined as never,
            text: key => ({ key }) as never,
            translate: key => key,
            error: (code, message, cause) => Object.assign(new Error(message), { code, cause }) as never,
            isPureMusicText: () => false,
            pageStore: () => ({
                get: key => memoryStore.get(key) ?? null,
                set: (key, value) => {
                    if (value === null) memoryStore.delete(key);
                    else memoryStore.set(key, value);
                },
                keys: () => [...memoryStore.keys()],
            }),
            ...(web ? { web } : {}),
        });
    };

    beforeEach(() => {
        memoryStore = new Map<string, string>();
        configureNeteaseEnv({
            apiBase: '/__folia_source_api/netease',
            cookieFormLogin: true,
            personalRadarRecommendations: true,
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    describe('1. Login expiry and error reporting', () => {
        it('propagates auth-required on 301 across playlists, albums, daily songs, and personal radar', async () => {
            const source = createNeteaseSource();
            vi.spyOn(neteaseApi, 'hasAccountSession').mockReturnValue(true);
            vi.spyOn(neteaseApi, 'getUserPlaylists').mockResolvedValue({ code: 301, msg: '需要登录' });
            vi.spyOn(neteaseApi, 'getFavoriteAlbums').mockResolvedValue({ code: 301, msg: '需要登录' });
            vi.spyOn(neteaseApi, 'getDailyRecommendedSongs').mockResolvedValue({ code: 301, msg: '需要登录', songs: [] } as unknown as { songs: [] });
            vi.spyOn(neteaseApi, 'getDailyRecommendedPlaylists').mockResolvedValue({ code: 301, msg: '需要登录' });
            vi.spyOn(neteaseApi, 'getHomeBlocks').mockResolvedValue({ code: 301, msg: '需要登录' });

            await expect(source.capabilities['library@1']!.getUserPlaylists!('1001', 50, 0))
                .rejects.toMatchObject({ code: 'auth-required' });
            await expect(source.capabilities['library@1']!.getUserAlbums!('1001', 50, 0))
                .rejects.toMatchObject({ code: 'auth-required' });
            await expect(source.capabilities['recommendations@1']!.getDailySongs!())
                .rejects.toMatchObject({ code: 'auth-required' });
            await expect(source.capabilities['recommendations@1']!.getRecommendedCollections!(20))
                .rejects.toMatchObject({ code: 'auth-required' });
        });

        it('distinguishes 502 bridge refusal from invalid cookie during Android cookie sign-in', async () => {
            const source = createNeteaseSource();
            vi.spyOn(neteaseApi, 'verifyCookieAccount').mockResolvedValueOnce({
                status: { code: 502, msg: 'Upstream timeout' },
                account: { code: 502, msg: 'Upstream timeout' },
            });
            await expect(source.capabilities['auth@1']!.submitLoginForm!({ cookie: 'sample_token' }))
                .rejects.toMatchObject({ code: 'unavailable' });

            vi.spyOn(neteaseApi, 'verifyCookieAccount').mockResolvedValueOnce({
                status: { code: 200, data: { code: 200, profile: null } },
                account: { code: 200, profile: null, account: null },
            });
            await expect(source.capabilities['auth@1']!.submitLoginForm!({ cookie: 'expired_token' }))
                .rejects.toMatchObject({ code: 'auth-required' });
        });

        it('keeps partial resilience on Android personal radar when one endpoint fails transiently', async () => {
            const source = createNeteaseSource();
            vi.spyOn(neteaseApi, 'hasAccountSession').mockReturnValue(true);
            vi.spyOn(neteaseApi, 'getDailyRecommendedPlaylists').mockResolvedValue({ code: 502, msg: 'Transient failure' });
            vi.spyOn(neteaseApi, 'getHomeBlocks').mockResolvedValue({
                code: 200,
                data: {
                    blocks: [{
                        blockCode: 'HOMEPAGE_BLOCK_MGC_PLAYLIST',
                        creatives: [{
                            creativeType: 'list',
                            resources: [{
                                resourceType: 'list',
                                resourceId: '5320167908',
                                uiElement: {
                                    mainTitle: { title: '时光雷达' },
                                    image: { imageUrl: 'https://p4.music.126.net/radar.jpg' },
                                },
                                resourceExtInfo: { specialType: 100 },
                            }],
                        }],
                    }],
                },
            });

            const list = await source.capabilities['recommendations@1']!.getRecommendedCollections!(10);
            expect(list).toHaveLength(1);
            expect(list[0].id).toBe('5320167908');
        });
    });

    describe('2. Pagination and lazy loading', () => {
        it('honors NetEase `more` flag on /user/playlist even when offset 0 returns limit + 1 items', async () => {
            const source = createNeteaseSource();
            vi.spyOn(neteaseApi, 'getUserPlaylists').mockResolvedValueOnce({
                code: 200,
                more: true,
                playlist: [
                    { id: 1, name: '我喜欢的音乐', specialType: 5, creator: { userId: 7 } },
                    { id: 2, name: '歌单 2', creator: { userId: 7 } },
                    { id: 3, name: '歌单 3', creator: { userId: 7 } },
                ],
            });

            const page = await source.capabilities['library@1']!.getUserPlaylists!('7', 2, 0);
            expect(page.items).toHaveLength(3);
            expect(page.hasMore).toBe(true);
            expect(page.nextOffset).toBe(3);
        });

        it('honors explicit total/hasMore/nextOffset on /playlist/track/all when catalog songs are missing', async () => {
            const source = createNeteaseSource();
            vi.spyOn(neteaseApi, 'getPlaylistTracks').mockResolvedValueOnce({
                code: 200,
                songs: [
                    { id: 101, name: 'Track 1', ar: [{ id: 1, name: 'A' }], al: { id: 10, name: 'Al' }, dt: 180000 },
                    { id: 102, name: 'Track 2', ar: [{ id: 1, name: 'A' }], al: { id: 10, name: 'Al' }, dt: 180000 },
                ],
                total: 5,
                hasMore: true,
                nextOffset: 3,
            });

            const page = await source.capabilities['catalog@1']!.getPlaylistTracks!('999', 3, 0);
            expect(page.items).toHaveLength(2);
            expect(page.hasMore).toBe(true);
            expect(page.nextOffset).toBe(3);
            expect(page.total).toBe(5);
        });

        it('deduplicates overlapping favorite albums across pages and stops cleanly on empty pages', async () => {
            const album = (id: string): ProviderCollection => ({
                id,
                providerId: 'netease',
                type: 'album',
                name: `Album ${id}`,
                coverUrl: '',
            });
            const getUserAlbums = vi.fn()
                .mockResolvedValueOnce({ items: [album('1'), album('2')], hasMore: true, nextOffset: 2 })
                .mockResolvedValueOnce({ items: [album('2'), album('3')], hasMore: true, nextOffset: 4 })
                .mockResolvedValueOnce({ items: [], hasMore: true, nextOffset: 6 });

            const result = await loadAllFavoriteAlbums({ getUserAlbums }, 'user-1', () => true, 2);
            expect(result.map(item => item.id)).toEqual(['1', '2', '3']);
            expect(getUserAlbums).toHaveBeenCalledTimes(3);
        });

        it('paginates NetEase getUserAlbums past 100 and avoids clobbering total with 0 on later offsets', async () => {
            const source = createNeteaseSource();
            const rawAlbums = (start: number, count: number) => Array.from({ length: count }, (_, idx) => ({
                id: start + idx,
                name: `Album ${start + idx}`,
                size: 10,
                picUrl: 'https://p1.music.126.net/cover.jpg',
                artists: [{ id: 1, name: 'Artist' }],
            }));

            vi.spyOn(neteaseApi, 'getFavoriteAlbums')
                .mockResolvedValueOnce({ code: 200, count: 168, hasMore: true, data: rawAlbums(1, 60) })
                .mockResolvedValueOnce({ code: 200, count: 0, hasMore: true, data: rawAlbums(61, 60) })
                .mockResolvedValueOnce({ code: 200, hasMore: false, data: rawAlbums(121, 48) });

            const page1 = await source.capabilities['library@1']!.getUserAlbums!('1001', 60, 0);
            expect(page1.items).toHaveLength(60);
            expect(page1.total).toBe(168);
            expect(page1.hasMore).toBe(true);
            expect(page1.nextOffset).toBe(60);

            const page2 = await source.capabilities['library@1']!.getUserAlbums!('1001', 60, 60);
            expect(page2.items).toHaveLength(60);
            expect(page2.total).toBeUndefined();
            expect(page2.hasMore).toBe(true);
            expect(page2.nextOffset).toBe(120);

            const page3 = await source.capabilities['library@1']!.getUserAlbums!('1001', 60, 120);
            expect(page3.items).toHaveLength(48);
            expect(page3.hasMore).toBe(false);
            expect(page3.nextOffset).toBe(168);
        });
    });

    describe('3. Audio URL freshness and cache resilience', () => {
        it('appends timestamp on /song/url/v1 requests so expired URL recovery bypasses stale caches', async () => {
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
                ok: true,
                status: 200,
                text: async () => JSON.stringify({
                    code: 200,
                    data: [{ id: 12345, url: 'http://m7.music.126.net/track.mp3', code: 200, level: 'exhigh' }],
                }),
            } as unknown as Response);

            memoryStore.set('cookie', 'MUSIC_U=mock_unit_session');
            const source = createNeteaseSource();
            const audio = await source.capabilities['playback.audio@1']!.getAudioSource!(
                { id: '12345', title: 'Song', artists: [] },
                'high',
            );

            expect(audio?.url).toBe('https://m7.music.126.net/track.mp3');
            const requestedUrl = String(fetchSpy.mock.calls[0]?.[0] ?? '');
            expect(requestedUrl).toContain('/song/url/v1');
            expect(requestedUrl).toContain('timestamp=');
        });

        it('evicts failed chorus lookups from cache so a subsequent retry succeeds', async () => {
            const source = createNeteaseSource();
            const chorusSpy = vi.spyOn(neteaseApi, 'getChorus')
                .mockRejectedValueOnce(new Error('transient offline'))
                .mockResolvedValueOnce({ code: 200, chorus: [{ startTime: 10_000, endTime: 25_000 }] });
            vi.spyOn(neteaseApi, 'getLyric').mockResolvedValue({
                code: 200,
                lrc: { lyric: '[00:01.00]hello' },
            });

            const first = await source.capabilities['lyrics@1']!.getLyrics!({ id: '777001', title: 'S', artists: [] });
            expect(first?.chorusRanges).toEqual([]);

            const second = await source.capabilities['lyrics@1']!.getLyrics!({ id: '777001', title: 'S', artists: [] });
            expect(second?.chorusRanges).toEqual([{ startTime: 10, endTime: 25 }]);
            expect(chorusSpy).toHaveBeenCalledTimes(2);
        });
    });

    describe('4. Cloud like mutation response validation', () => {
        it('rejects 301/502 like refusals instead of faking success and appends timestamp on /like', async () => {
            const source = createNeteaseSource();
            const song = { id: '5201314', title: 'Track', artists: [] };

            vi.spyOn(neteaseApi, 'likeSong').mockResolvedValueOnce({ code: 301, msg: '需要登录' });
            await expect(source.capabilities['mutations@1']!.likeSong!(song, true))
                .rejects.toMatchObject({ code: 'auth-required' });

            vi.spyOn(neteaseApi, 'likeSong').mockResolvedValueOnce({ code: 502, msg: 'Upstream error' });
            await expect(source.capabilities['mutations@1']!.likeSong!(song, true))
                .rejects.toMatchObject({ code: 'unavailable' });

            vi.spyOn(neteaseApi, 'likeSong').mockResolvedValueOnce({ code: 200 });
            await expect(source.capabilities['mutations@1']!.likeSong!(song, false))
                .resolves.toBeUndefined();

            vi.restoreAllMocks();
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
                ok: true,
                status: 200,
                text: async () => JSON.stringify({ code: 200 }),
            } as unknown as Response);
            memoryStore.set('cookie', 'MUSIC_U=mock_unit_session');
            await neteaseApi.likeSong(5201314, true);
            const url = String(fetchSpy.mock.calls[0]?.[0] ?? '');
            expect(url).toContain('/like?id=5201314&like=true');
            expect(url).toContain('timestamp=');
        });

        it('keeps Android cookie form login and personal radar disabled when env switches are omitted or false', async () => {
            configureNeteaseEnv(undefined);
            const desktopSource = createNeteaseSource();
            expect(desktopSource.capabilities['auth@1']!.submitLoginForm).toBeUndefined();

            configureNeteaseEnv({ apiBase: 'https://example.invalid/netease' });
            const webSource = createNeteaseSource();
            expect(webSource.capabilities['auth@1']!.submitLoginForm).toBeUndefined();

            const homeBlocksSpy = vi.spyOn(neteaseApi, 'getHomeBlocks');
            const personalizedSpy = vi.spyOn(neteaseApi, 'getPersonalizedPlaylists').mockResolvedValue({
                code: 200,
                result: [{ id: 88, name: 'Public Pick', picUrl: 'https://p1.music.126.net/p.jpg' }],
            });
            vi.spyOn(neteaseApi, 'hasAccountSession').mockReturnValue(false);

            const list = await webSource.capabilities['recommendations@1']!.getRecommendedCollections!(10);
            expect(homeBlocksSpy).not.toHaveBeenCalled();
            expect(personalizedSpy).toHaveBeenCalledTimes(1);
            expect(list.map(item => item.id)).toEqual(['88']);
        });

        it('does not trigger Android runtime branches in Electron even when VITE_ANDROID_APP=true', () => {
            vi.stubEnv('MODE', 'production');
            vi.stubEnv('VITE_ANDROID_APP', 'true');
            vi.stubGlobal('window', {
                electron: { getSettings: vi.fn() },
            });

            expect(isAndroidRuntime()).toBe(false);
            expect(resolveAndroidNativeSourceApiBase('netease')).toBe('');

            const androidRuntime = isAndroidRuntime();
            configureNeteaseEnv({
                apiBase: resolveAndroidNativeSourceApiBase('netease'),
                cookieFormLogin: androidRuntime,
                personalRadarRecommendations: androidRuntime,
            });
            const source = createNeteaseSource();
            expect(source.capabilities['auth@1']!.submitLoginForm).toBeUndefined();
        });
    });

    describe('5. Logout cookie isolation and anonymous cache invalidation', () => {
        it('uses credentials: omit on Android local bridge for logged-out status/logout routes while keeping remote web API include', async () => {
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
                ok: true,
                status: 200,
                text: async () => JSON.stringify({ code: 301 }),
            }) as unknown as Response);

            await neteaseApi.getLoginStatus();
            await neteaseApi.getUserAccount();
            await neteaseApi.logout();

            expect(fetchSpy).toHaveBeenCalledTimes(3);
            for (const call of fetchSpy.mock.calls) {
                const url = String(call[0]);
                const init = call[1] as RequestInit | undefined;
                expect(url).not.toContain('cookie=');
                expect(init?.credentials).toBe('omit');
            }

            // Remote web API keeps credentials: 'include' for compatibility.
            fetchSpy.mockClear();
            configureNeteaseEnv({ apiBase: 'https://example.invalid/netease' });
            await neteaseApi.getLoginStatus();
            expect((fetchSpy.mock.calls[0]?.[1] as RequestInit | undefined)?.credentials).toBe('include');
        });

        it('clears both cookie and anonymous_cookie on logout()', async () => {
            memoryStore.set('cookie', 'MUSIC_U=user_token');
            memoryStore.set('anonymous_cookie', 'MUSIC_A=anon_token');
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
                ok: true,
                status: 200,
                text: async () => JSON.stringify({ code: 200 }),
            } as unknown as Response);

            const source = createNeteaseSource();
            await source.capabilities['auth@1']!.logout!();

            expect(memoryStore.has('cookie')).toBe(false);
            expect(memoryStore.has('anonymous_cookie')).toBe(false);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('/logout?cookie=MUSIC_U%3Duser_token');
        });

        it('clears anonymous_cookie and silently resets native bridge on signInRanOut() when cookie was not replaced', async () => {
            memoryStore.set('cookie', 'MUSIC_U=expired_user');
            memoryStore.set('anonymous_cookie', 'MUSIC_A=stale_anon');
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
                const url = String(input);
                if (url.includes('/logout')) {
                    throw new Error('bridge offline');
                }
                return {
                    ok: true,
                    status: 200,
                    text: async () => JSON.stringify({ code: 301 }),
                } as unknown as Response;
            });
            vi.spyOn(console, 'warn').mockImplementation(() => {});

            const source = createNeteaseSource();
            await expect(source.capabilities['auth@1']!.getLoginStatus!()).resolves.toBeNull();
            await expect(source.capabilities['auth@1']!.signInRanOut!()).resolves.toBeUndefined();

            expect(memoryStore.has('cookie')).toBe(false);
            expect(memoryStore.has('anonymous_cookie')).toBe(false);
            const logoutCall = fetchSpy.mock.calls.find(call => String(call[0]).includes('/logout'));
            expect(logoutCall).toBeDefined();
            expect(String(logoutCall?.[0])).toContain('cookie=MUSIC_U%3Dexpired_user');
            expect((logoutCall?.[1] as RequestInit | undefined)?.credentials).toBe('omit');
        });

        it('does not clear new cookie or trigger native logout on signInRanOut() when a newer login replaced the cookie', async () => {
            memoryStore.set('cookie', 'MUSIC_U=old_user');
            memoryStore.set('anonymous_cookie', 'MUSIC_A=current_anon');
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
                ok: true,
                status: 200,
                text: async () => JSON.stringify({ code: 301 }),
            } as unknown as Response);
            vi.spyOn(console, 'log').mockImplementation(() => {});

            const source = createNeteaseSource();
            await expect(source.capabilities['auth@1']!.getLoginStatus!()).resolves.toBeNull();
            const callsBeforeRanOut = fetchSpy.mock.calls.length;

            // Simulate a concurrent login replacing the cookie before signInRanOut runs.
            memoryStore.set('cookie', 'MUSIC_U=fresh_user');
            await source.capabilities['auth@1']!.signInRanOut!();

            expect(memoryStore.get('cookie')).toBe('MUSIC_U=fresh_user');
            expect(memoryStore.get('anonymous_cookie')).toBe('MUSIC_A=current_anon');
            expect(fetchSpy).toHaveBeenCalledTimes(callsBeforeRanOut);
        });
    });

    describe('6. Native Capacitor plugin async transport and fetch fallback', () => {
        it('routes Android local bridge requests and anonymous registration through FoliaAndroid.neteaseApiRequest when available', async () => {
            const neteaseApiRequest = vi.fn(async (options: { route: string; query?: string; timeoutMs?: number }) => {
                if (options.route === '/register/anonimous') {
                    return {
                        statusCode: 200,
                        bodyJson: JSON.stringify({ code: 200, cookie: 'MUSIC_A=native_anon_token' }),
                    };
                }
                return {
                    statusCode: 200,
                    bodyJson: JSON.stringify({
                        code: 200,
                        data: [{ id: 12345, url: 'http://m7.music.126.net/plugin-track.mp3', code: 200, level: 'exhigh' }],
                    }),
                };
            });
            vi.stubGlobal('window', {
                Capacitor: {
                    isNativePlatform: () => true,
                    getPlatform: () => 'android',
                    Plugins: {
                        FoliaAndroid: {
                            neteaseApiRequest,
                        },
                    },
                },
            });
            const fetchSpy = vi.spyOn(globalThis, 'fetch');

            const source = createNeteaseSource();
            const audio = await source.capabilities['playback.audio@1']!.getAudioSource!(
                { id: '12345', title: 'Song', artists: [] },
                'high',
            );

            expect(audio?.url).toBe('https://m7.music.126.net/plugin-track.mp3');
            expect(fetchSpy).not.toHaveBeenCalled();
            expect(neteaseApiRequest).toHaveBeenCalledTimes(2);
            expect(neteaseApiRequest.mock.calls[0]?.[0]).toMatchObject({
                route: '/register/anonimous',
                timeoutMs: 60_000,
            });
            expect(neteaseApiRequest.mock.calls[1]?.[0]?.route).toBe('/song/url/v1');
            expect(neteaseApiRequest.mock.calls[1]?.[0]?.query).toContain('timestamp=');
            expect(neteaseApiRequest.mock.calls[1]?.[0]?.query).toContain('cookie=MUSIC_A%3Dnative_anon_token');
            expect(neteaseApiRequest.mock.calls[1]?.[0]?.timeoutMs).toBe(60_000);
        });

        it('preserves httpErrorStatusOf, NeteaseLoginHttpError, networkFailure mapping, and AbortSignal cancellation on plugin transport', async () => {
            const neteaseApiRequest = vi.fn();
            vi.stubGlobal('window', {
                Capacitor: {
                    isNativePlatform: () => true,
                    getPlatform: () => 'android',
                    Plugins: {
                        FoliaAndroid: {
                            neteaseApiRequest,
                        },
                    },
                },
            });
            memoryStore.set('cookie', 'MUSIC_U=mock_session');

            // 1) Non-2xx status attaches httpErrorStatusOf.
            neteaseApiRequest.mockResolvedValueOnce({
                statusCode: 502,
                bodyJson: JSON.stringify({ code: 502, msg: 'Bad Gateway' }),
            });
            const answer = await neteaseApi.getUserPlaylists(1001, 10, 0);
            expect(answer).toEqual({ code: 502, msg: 'Bad Gateway' });
            expect(httpErrorStatusOf(answer)).toBe(502);

            // 2) Non-2xx status on sign-in endpoint throws NeteaseLoginHttpError.
            neteaseApiRequest.mockResolvedValueOnce({
                statusCode: 502,
                bodyJson: JSON.stringify({ code: 502, msg: 'Sign-in upstream failed' }),
            });
            await expect(neteaseApi.getQrKey()).rejects.toBeInstanceOf(NeteaseLoginHttpError);

            // 3) Plugin promise rejection maps to isNeteaseNetworkFailure.
            neteaseApiRequest.mockRejectedValueOnce(new Error('NetEase API executor is saturated'));
            let caught: unknown;
            try {
                await neteaseApi.getUserPlaylists(1001, 10, 0);
            } catch (err) {
                caught = err;
            }
            expect(isNeteaseNetworkFailure(caught)).toBe(true);

            // 4) Caller AbortSignal immediately rejects an in-flight plugin call.
            neteaseApiRequest.mockImplementationOnce(() => new Promise(() => {}));
            const controller = new AbortController();
            const pending = requestNeteaseRoute('/user/record', 'uid=1001', controller.signal);
            controller.abort();
            let abortCaught: unknown;
            try {
                await pending;
            } catch (err) {
                abortCaught = err;
            }
            expect(isNeteaseNetworkFailure(abortCaught)).toBe(true);
        });

        it('falls back to same-origin fetch when FoliaAndroid.neteaseApiRequest is unavailable', async () => {
            vi.stubGlobal('window', {
                Capacitor: {
                    isNativePlatform: () => true,
                    getPlatform: () => 'android',
                    Plugins: {
                        FoliaAndroid: {},
                    },
                },
            });
            memoryStore.set('cookie', 'MUSIC_U=fallback_session');
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
                ok: true,
                status: 200,
                text: async () => JSON.stringify({ code: 200, playlist: [] }),
            } as unknown as Response);

            const res = await neteaseApi.getUserPlaylists(1001, 10, 0);
            expect(res).toEqual({ code: 200, playlist: [] });
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('/__folia_source_api/netease/user/playlist');
        });
    });
});
