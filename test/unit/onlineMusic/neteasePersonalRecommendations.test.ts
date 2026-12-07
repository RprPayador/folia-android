import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    extractPersonalHomepageRadarPlaylists,
    filterPersonalGeneratedRecommendResources,
    isPersonalGeneratedRecommendResource,
    NETEASE_MGC_RADAR_BLOCK_CODE,
    NETEASE_OFFICIAL_RADAR_USER_TYPE,
    NETEASE_PERSONAL_RADAR_SPECIAL_TYPE,
    NETEASE_TOPLIST_SPECIAL_TYPE,
} from '../../../sources/netease/core/personalRecommendations';
import { neteaseApi } from '../../../sources/netease/core/netease';
import { setNeteaseEnv } from '../../../sources/netease/core/neteaseEnv';
import { createNeteaseSource } from '../../../sources/netease/core/neteaseProvider';

// Verifies strict data-semantics filtering for NetEase account-generated personalized playlists (Daily Mix & Personal Radar).

describe('NetEase personal recommendations semantic filter', () => {
    it('accepts official MGC personal radar resources and rejects UGC/chart/hot items regardless of title', () => {
        const items = [
            {
                id: 3136952023,
                name: '私人雷达',
                alg: 'alg_mgc_red',
                creator: { userId: 1, userType: NETEASE_OFFICIAL_RADAR_USER_TYPE, nickname: '云音乐私人雷达' },
                trackCount: 55,
            },
            {
                id: 2829816518,
                name: 'Custom Foreign Mix',
                alg: 'alg_mgc_red_lan',
                creator: { userId: 2, userType: NETEASE_OFFICIAL_RADAR_USER_TYPE, nickname: '云音乐官方歌单' },
                trackCount: 57,
            },
            {
                id: 5320167908,
                name: 'Untitled Personal Mix',
                specialType: NETEASE_PERSONAL_RADAR_SPECIAL_TYPE,
                alg: 'official_image_album_offline_time',
            },
            // Spoofed title by an ordinary UGC user MUST be rejected by data semantics
            {
                id: 9990001,
                name: '私人雷达 每日推荐 官方精选',
                alg: 'bysong_play_rt',
                specialType: 0,
                creator: { userId: 42, userType: 0, nickname: 'RandomUser' },
            },
            // Generic UGC similarity recommendation
            {
                id: 6634344267,
                name: 'Jazz Ballads',
                alg: 'bytrack_play_rt',
                creator: { userId: 88, userType: 200, nickname: 'Curator' },
            },
            // Chart / Toplist MUST be rejected even if alg is modified
            {
                id: 19723756,
                name: '飙升榜',
                specialType: NETEASE_TOPLIST_SPECIAL_TYPE,
                ToplistType: 'S',
                alg: 'alg_mgc_chart',
            },
            // Featured / Hot editorial playlist MUST be rejected
            {
                id: 7770002,
                name: '欧美热歌精选',
                specialType: 20,
                alg: 'highQuality',
                creator: { userId: 3, userType: 10, nickname: '云音乐官方歌单' },
            },
        ];

        const filtered = filterPersonalGeneratedRecommendResources(items);
        expect(filtered.map(item => item.id)).toEqual([3136952023, 2829816518, 5320167908]);

        // Verify direct predicate rejects spoofed title & malformed rows
        expect(isPersonalGeneratedRecommendResource(items[3])).toBe(false);
        expect(isPersonalGeneratedRecommendResource(items[5])).toBe(false);
        expect(isPersonalGeneratedRecommendResource({ id: 0, alg: 'alg_mgc_red' })).toBe(false);
        expect(isPersonalGeneratedRecommendResource(null)).toBe(false);
    });

    it('extracts only HOMEPAGE_BLOCK_MGC_PLAYLIST creatives and ignores generic/VIP/chart homepage blocks', () => {
        const response = {
            code: 200,
            data: {
                blocks: [
                    {
                        blockCode: 'HOMEPAGE_BLOCK_PLAYLIST_RCMD',
                        uiElement: { subTitle: { title: '推荐歌单' } },
                        creatives: [
                            {
                                creativeType: 'list',
                                creativeId: '13003761584',
                                alg: 'alg-music-rec-village_playlist-vec-s2p',
                                resources: [{
                                    resourceType: 'list',
                                    resourceId: '13003761584',
                                    uiElement: { mainTitle: { title: '热门大众歌单' } },
                                    resourceExtInfo: { specialType: 0, playCount: 1000 },
                                }],
                            },
                        ],
                    },
                    {
                        blockCode: 'HOMPAGE_BLOCK_VIP_RCMD',
                        creatives: [
                            {
                                creativeType: 'list',
                                creativeId: '888888',
                                resources: [{
                                    resourceType: 'list',
                                    resourceId: '888888',
                                    uiElement: { mainTitle: { title: '黑胶VIP热歌' } },
                                    resourceExtInfo: { specialType: 20 },
                                }],
                            },
                        ],
                    },
                    {
                        blockCode: NETEASE_MGC_RADAR_BLOCK_CODE,
                        uiElement: { subTitle: { title: 'RprPayador的雷达歌单' } },
                        creatives: [
                            {
                                creativeType: 'list',
                                creativeId: '5320167908',
                                alg: 'official_image_album_offline_time',
                                logInfo: JSON.stringify({ mgc_type: 'mgc_time' }),
                                resources: [{
                                    resourceType: 'list',
                                    resourceId: '5320167908',
                                    alg: 'official_image_album_offline_time',
                                    logInfo: JSON.stringify({ mgc_type: 'mgc_time' }),
                                    uiElement: {
                                        mainTitle: { title: '还在听《XO Tour Llif3》吗|时光雷达' },
                                        image: { imageUrl: 'http://p4.music.126.net/radar-time.jpg' },
                                    },
                                    resourceExtInfo: { specialType: 100, playCount: 1587248512 },
                                }],
                            },
                            {
                                creativeType: 'list',
                                creativeId: '5362359247',
                                alg: 'official_image_album_sub_niche',
                                logInfo: JSON.stringify({ mgc_type: 'mgc_niche' }),
                                resources: [{
                                    resourceType: 'list',
                                    resourceId: '5362359247',
                                    alg: 'official_image_album_sub_niche',
                                    logInfo: JSON.stringify({ mgc_type: 'mgc_niche' }),
                                    uiElement: {
                                        mainTitle: { title: '从《loner》开启宝藏音乐环游|宝藏雷达' },
                                        image: { imageUrl: 'http://p3.music.126.net/radar-niche.jpg' },
                                    },
                                    resourceExtInfo: { specialType: 100, playCount: 894484672 },
                                }],
                            },
                            // Non-list resource or chart inside block must still be rejected
                            {
                                creativeType: 'list',
                                creativeId: '19723756',
                                resources: [{
                                    resourceType: 'list',
                                    resourceId: '19723756',
                                    uiElement: { mainTitle: { title: '排行榜' } },
                                    resourceExtInfo: { specialType: NETEASE_TOPLIST_SPECIAL_TYPE },
                                }],
                            },
                        ],
                    },
                ],
            },
        };

        const extracted = extractPersonalHomepageRadarPlaylists(response);
        expect(extracted).toHaveLength(2);
        expect(extracted[0]).toMatchObject({
            id: 5320167908,
            name: '还在听《XO Tour Llif3》吗|时光雷达',
            picUrl: 'https://p4.music.126.net/radar-time.jpg',
            copywriter: 'RprPayador的雷达歌单',
            specialType: 100,
        });
        expect(extracted[1]).toMatchObject({
            id: 5362359247,
            picUrl: 'https://p3.music.126.net/radar-niche.jpg',
        });
    });
});

describe('NetEase Android recommendations@1 & library@1 isolation', () => {
    const originalWindow = globalThis.window;

    beforeEach(() => {
        const memoryStore = new Map<string, string>();
        setNeteaseEnv({
            modId: 'netease',
            call: async () => undefined as never,
            text: key => ({ key }) as never,
            translate: key => key,
            error: (code, message) => Object.assign(new Error(message), { code }) as never,
            isPureMusicText: () => false,
            pageStore: () => ({
                get: key => memoryStore.get(key) ?? null,
                set: (key, value) => {
                    if (value === null) memoryStore.delete(key);
                    else memoryStore.set(key, value);
                },
                keys: () => [...memoryStore.keys()],
            }),
            web: { apiBase: '/__folia_source_api/netease' },
        });
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: {
                ...(originalWindow ?? {}),
                Capacitor: { isNativePlatform: () => true },
            },
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: originalWindow,
        });
    });

    it('returns only deduplicated account-generated radar playlists on Android and never falls back to /personalized', async () => {
        vi.spyOn(neteaseApi, 'hasAccountSession').mockReturnValue(true);
        const personalizedSpy = vi.spyOn(neteaseApi, 'getPersonalizedPlaylists').mockResolvedValue({
            result: [{ id: 1001, name: 'Generic Hot List' }],
        });
        vi.spyOn(neteaseApi, 'getDailyRecommendedPlaylists').mockResolvedValue({
            code: 200,
            recommend: [
                {
                    id: 3136952023,
                    name: '私人雷达',
                    picUrl: 'https://p1.music.126.net/radar.jpg',
                    alg: 'alg_mgc_red',
                    creator: { userId: 1, userType: 10, nickname: '云音乐私人雷达' },
                    trackCount: 55,
                },
                {
                    id: 6634344267,
                    name: '私人雷达冒充歌单',
                    picUrl: 'https://p1.music.126.net/ugc.jpg',
                    alg: 'bysong_play_rt',
                    creator: { userId: 99, userType: 0, nickname: 'UGCUser' },
                },
                {
                    id: 2829816518,
                    name: '欧美私人雷达',
                    picUrl: 'https://p1.music.126.net/en-radar.jpg',
                    alg: 'alg_mgc_red_lan',
                    creator: { userId: 2, userType: 10, nickname: '云音乐官方歌单' },
                },
            ],
        });
        vi.spyOn(neteaseApi, 'getHomeBlocks').mockResolvedValue({
            code: 200,
            data: {
                blocks: [
                    {
                        blockCode: 'HOMEPAGE_BLOCK_PLAYLIST_RCMD',
                        creatives: [{
                            creativeType: 'list',
                            creativeId: '777777',
                            resources: [{
                                resourceType: 'list',
                                resourceId: '777777',
                                uiElement: { mainTitle: { title: '通用推荐歌单' } },
                                resourceExtInfo: { specialType: 0 },
                            }],
                        }],
                    },
                    {
                        blockCode: NETEASE_MGC_RADAR_BLOCK_CODE,
                        uiElement: { subTitle: { title: '你的雷达歌单' } },
                        creatives: [
                            {
                                creativeType: 'list',
                                creativeId: '2829816518',
                                alg: 'official_image_red',
                                logInfo: '{"mgc_type":"mgc_2019"}',
                                resources: [{
                                    resourceType: 'list',
                                    resourceId: '2829816518',
                                    uiElement: { mainTitle: { title: '欧美私人雷达' } },
                                    resourceExtInfo: { specialType: 100 },
                                }],
                            },
                            {
                                creativeType: 'list',
                                creativeId: '5320167908',
                                alg: 'official_image_album_offline_time',
                                logInfo: '{"mgc_type":"mgc_time"}',
                                resources: [{
                                    resourceType: 'list',
                                    resourceId: '5320167908',
                                    uiElement: {
                                        mainTitle: { title: '时光雷达' },
                                        image: { imageUrl: 'http://p4.music.126.net/time.jpg' },
                                    },
                                    resourceExtInfo: { specialType: 100 },
                                }],
                            },
                        ],
                    },
                ],
            },
        });

        const source = createNeteaseSource();
        const collections = await source.capabilities['recommendations@1']!.getRecommendedCollections!(20);

        expect(personalizedSpy).not.toHaveBeenCalled();
        expect(collections.map(item => item.id)).toEqual(['3136952023', '2829816518', '5320167908']);
    });

    it('returns empty recommendations when signed out on Android without calling /personalized', async () => {
        vi.spyOn(neteaseApi, 'hasAccountSession').mockReturnValue(false);
        const personalizedSpy = vi.spyOn(neteaseApi, 'getPersonalizedPlaylists').mockResolvedValue({
            result: [{ id: 1001, name: 'Generic Hot List' }],
        });

        const source = createNeteaseSource();
        const collections = await source.capabilities['recommendations@1']!.getRecommendedCollections!(20);

        expect(collections).toEqual([]);
        expect(personalizedSpy).not.toHaveBeenCalled();
    });

    it('keeps collected playlists and collected albums completely unaffected', async () => {
        vi.spyOn(neteaseApi, 'getUserPlaylists').mockResolvedValue({
            code: 200,
            playlist: [
                { id: 101, name: '我喜欢的音乐', specialType: 5, creator: { userId: 1490160909, nickname: 'Owner' }, trackCount: 120 },
                { id: 102, name: '收藏的精选歌单', specialType: 0, creator: { userId: 888, nickname: 'Friend' }, trackCount: 45 },
            ],
        });
        vi.spyOn(neteaseApi, 'getFavoriteAlbums').mockResolvedValue({
            code: 200,
            hasMore: false,
            data: [
                { id: 201, name: 'Sonny Boy Soundtrack', picUrl: 'https://p1.music.126.net/sb.jpg', size: 22 },
            ],
        });

        const source = createNeteaseSource();
        const playlists = await source.capabilities['library@1']!.getUserPlaylists!('1490160909', 50, 0);
        const albums = await source.capabilities['library@1']!.getUserAlbums!('1490160909', 50, 0);

        expect(playlists.items.map(item => item.id)).toEqual(['101', '102']);
        expect(playlists.items[0].isLiked).toBe(true);
        expect(albums.items.map(item => item.id)).toEqual(['201']);
    });
});
