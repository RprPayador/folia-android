// @builtin-sources
import { beforeEach, describe, expect, it } from 'vitest';
import { bodianCollectionItems, clearBodianLibraryCache } from '../../../sources/bodian/client/bodianLibrary';
import { answerBodianRequests, lazyBodian } from '../helpers/bodianSource';

// test/unit/onlineMusic/bodianLibrary.test.ts
// The library of the Bodian source mod as the host has it (registered by the unit setup); requests to its main entry
// are answered here.

const { request } = answerBodianRequests();
const bodianLibrary = lazyBodian(provider => provider.library);

beforeEach(() => { request.mockReset(); clearBodianLibraryCache(); });

describe('Bodian library adapter', () => {
    it('continues after an album-only upstream page to find later collected playlists', async () => {
        request.mockResolvedValueOnce({ liked: {}, owned: {}, collected: {
            playLists: [], bodianPagination: { nextOffset: 100, hasMore: true },
        } }).mockResolvedValueOnce({ liked: {}, owned: {}, collected: {
            playLists: [{ id: 3, name: 'Later playlist', sourceType: 4 }],
            bodianPagination: { nextOffset: 101, hasMore: false },
        } });
        const page = await bodianLibrary.getUserPlaylists('100', 50, 0);
        expect(page.items.map(item => item.id)).toEqual(['3']);
        expect(page.hasMore).toBe(false);
        expect(request).toHaveBeenLastCalledWith('user_playlists', { limit: 100, offset: 100 });
    });

    it('preserves an empty album page cursor and normalizes album identity on the following page', async () => {
        request.mockResolvedValueOnce({ albumList: [], bodianPagination: { nextOffset: 50, hasMore: true } })
            .mockResolvedValueOnce({ albumList: [{ id: 999, albumId: 123, name: 'Album', artist: 'Artist', sourceType: 6,
                musicCount: 10, pic: 'http://img1.kwcdn.kuwo.cn/album.jpg' }],
            bodianPagination: { nextOffset: 51, hasMore: false } });
        const first = await bodianLibrary.getUserAlbums!('100', 50, 0);
        expect(first).toMatchObject({ items: [], nextOffset: 50, hasMore: true });
        const last = await bodianLibrary.getUserAlbums!('100', 50, first.nextOffset);
        expect(last.items[0]).toMatchObject({ providerId: 'bodian', id: '123', type: 'album', name: 'Album', trackCount: 10,
            artists: [{ name: 'Artist' }], coverUrl: 'http://img1.kwcdn.kuwo.cn/album.jpg' });
        expect(last).toMatchObject({ nextOffset: 51, hasMore: false });
        expect(last.total).toBeUndefined();
    });
    it('combines owned, liked and collected playlists once then pages the stable snapshot', async () => {
        request.mockResolvedValue({
            liked: { id: 1, name: '喜欢', sourceType: 5, isFond: 1 },
            owned: { playLists: [{ id: 2, name: '自建', sourceType: 1 }] },
            collected: { playLists: [{ id: 3, name: '收藏', sourceType: 4 }], total: 1 },
        });
        const first = await bodianLibrary.getUserPlaylists('100', 2, 0);
        expect(first).toMatchObject({ total: 3, hasMore: true, nextOffset: 2 });
        expect(first.items.every(item => item.isOwned)).toBe(true);
        const second = await bodianLibrary.getUserPlaylists('100', 2, 2);
        expect(second.items[0]).toMatchObject({ id: '3', isOwned: false, providerData: { source: 4 } });
        expect(second.hasMore).toBe(false);
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('keeps users separate and refreshes the first page instead of retaining stale data', async () => {
        request.mockResolvedValue({ liked: {}, owned: { playLists: [] }, collected: {} });
        await bodianLibrary.getUserPlaylists('100', 50, 0);
        await bodianLibrary.getUserPlaylists('100', 50, 0);
        await bodianLibrary.getUserPlaylists('200', 50, 50);
        expect(request).toHaveBeenCalledTimes(3);
    });

    it('treats observed empty containers as empty but rejects malformed nonempty responses', () => {
        expect(bodianCollectionItems({}, 'playLists')).toEqual([]);
        expect(bodianCollectionItems([], 'playLists')).toEqual([]);
        expect(() => bodianCollectionItems({ error: 'rejected' }, 'playLists')).toThrow();
    });

    it('stops a stale-total liked page when it contains no tracks, and does not call the list whole', async () => {
        request.mockResolvedValueOnce({ list: [{ id: 1 }, { id: 2 }], total: 1000 })
            .mockResolvedValueOnce({ list: [], total: 1000 });
        await expect(bodianLibrary.getLikedSongIds!('100')).resolves.toEqual({ ids: ['1', '2'], whole: false });
        expect(request).toHaveBeenLastCalledWith('liked_songs', { limit: 100, offset: 2 });
    });

    it('calls the liked songs whole when the list ends at its own count, and fails on an answer without the list', async () => {
        request.mockResolvedValueOnce({ list: [{ id: 1 }, { id: 2 }], total: 2 });
        await expect(bodianLibrary.getLikedSongIds!('100')).resolves.toEqual({ ids: ['1', '2'], whole: true });

        request.mockResolvedValueOnce({});
        await expect(bodianLibrary.getLikedSongIds!('100')).rejects.toMatchObject({ code: 'invalid-response' });
    });

    it('counts the liked songs by the count the first page of the list gives, and gives none where it names none', async () => {
        request.mockResolvedValueOnce({ list: [{ id: 1 }, { id: 2 }], total: 5 });
        await expect(bodianLibrary.getLikedSongCount!('100')).resolves.toBe(5);
        expect(request.mock.calls).toEqual([['liked_songs', { limit: 100, offset: 0 }]]);

        request.mockResolvedValueOnce({ list: [{ id: 1 }] });
        await expect(bodianLibrary.getLikedSongCount!('100')).resolves.toBeNull();
    });

    it('fetches remaining Bodian liked pages concurrently when total is known and step is standard 100', async () => {
        const makeItems = (offset: number, count: number) => Array.from({ length: count }, (_, idx) => ({ id: offset + idx + 1 }));
        let inFlight = 0;
        let maxInFlight = 0;
        request.mockImplementation(async (_op: string, params?: Record<string, unknown>) => {
            const offset = typeof params?.offset === 'number' ? params.offset : 0;
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise(resolve => setTimeout(resolve, offset === 0 ? 5 : (600 - offset) / 20));
            inFlight -= 1;
            return { list: makeItems(offset, Math.min(100, 600 - offset)), total: 600 };
        });

        const result = await bodianLibrary.getLikedSongIds!('100');
        expect(maxInFlight).toBeGreaterThan(1);
        expect(maxInFlight).toBeLessThanOrEqual(4);
        expect(result.whole).toBe(true);
        expect(result.ids).toEqual(Array.from({ length: 600 }, (_, idx) => String(idx + 1)));
    });

    it('falls back to serial pagination on missing total or non-standard bodianPagination cursor, and fails on middle page error', async () => {
        const makeItems = (offset: number, count: number) => Array.from({ length: count }, (_, idx) => ({ id: offset + idx + 1 }));

        // Missing total -> serial
        let inFlight = 0;
        let maxInFlight = 0;
        request.mockImplementation(async (_op: string, params?: Record<string, unknown>) => {
            const offset = typeof params?.offset === 'number' ? params.offset : 0;
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise(resolve => setTimeout(resolve, 5));
            inFlight -= 1;
            if (offset === 0) return { list: makeItems(0, 100) };
            if (offset === 100) return { list: makeItems(100, 20) };
            return { list: [] };
        });
        const noTotal = await bodianLibrary.getLikedSongIds!('100');
        expect(maxInFlight).toBe(1);
        expect(noTotal.whole).toBe(true);
        expect(noTotal.ids).toHaveLength(120);

        // Non-standard bodianPagination cursor (nextOffset !== 100) -> serial
        request.mockReset();
        inFlight = 0;
        maxInFlight = 0;
        request.mockImplementation(async (_op: string, params?: Record<string, unknown>) => {
            const offset = typeof params?.offset === 'number' ? params.offset : 0;
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise(resolve => setTimeout(resolve, 5));
            inFlight -= 1;
            if (offset === 0) {
                return { list: makeItems(0, 100), total: 220, bodianPagination: { nextOffset: 120, hasMore: true } };
            }
            return { list: makeItems(120, 100), total: 220, bodianPagination: { nextOffset: 220, hasMore: false } };
        });
        const cursorFallback = await bodianLibrary.getLikedSongIds!('100');
        expect(maxInFlight).toBe(1);
        expect(cursorFallback.whole).toBe(true);
        expect(cursorFallback.ids).toHaveLength(200);
        expect(request).toHaveBeenNthCalledWith(2, 'liked_songs', { limit: 100, offset: 120 });

        // Middle page invalid-response rejects
        request.mockReset();
        request.mockImplementation(async (_op: string, params?: Record<string, unknown>) => {
            const offset = typeof params?.offset === 'number' ? params.offset : 0;
            if (offset === 200) return {};
            return { list: makeItems(offset, 100), total: 600 };
        });
        await expect(bodianLibrary.getLikedSongIds!('100')).rejects.toMatchObject({ code: 'invalid-response' });
    });

    it('fetches multi-page collected playlists concurrently with dedup, bounded concurrency, lower latency, and 60s cache reuse', async () => {
        const total = 900;
        const pageLatencyMs = 20;
        const makeCollected = (offset: number, count: number) => Array.from({ length: count }, (_, idx) => {
            // Inject a duplicate on page 2 (same sourceType + id as item 1 on page 1) to verify deduplication.
            const rawId = offset === 100 && idx === 0 ? 1 : offset + idx + 1;
            return { id: rawId, name: `Collected ${rawId}`, sourceType: 4 };
        });

        let inFlight = 0;
        let maxInFlight = 0;
        request.mockImplementation(async (_op: string, params?: Record<string, unknown>) => {
            const offset = typeof params?.offset === 'number' ? params.offset : 0;
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            const waitMs = offset === 0 ? pageLatencyMs : pageLatencyMs + Math.floor((total - offset) / 100) * 2;
            await new Promise(resolve => setTimeout(resolve, waitMs));
            inFlight -= 1;
            return {
                liked: offset === 0 ? { id: 9001, name: '喜欢', sourceType: 5, isFond: 1 } : {},
                owned: offset === 0 ? { playLists: [{ id: 9002, name: '自建', sourceType: 1 }] } : {},
                collected: { playLists: makeCollected(offset, Math.min(100, total - offset)), total },
            };
        });

        const startedAt = performance.now();
        const firstPage = await bodianLibrary.getUserPlaylists('100', 50, 0);
        const elapsedMs = performance.now() - startedAt;

        expect(maxInFlight).toBeGreaterThan(1);
        expect(maxInFlight).toBeLessThanOrEqual(4);
        // 9 pages serially at >= 20ms each would take >= 180ms; 1 probe + 2 concurrent batches of 4 stays well below.
        expect(elapsedMs).toBeLessThan(150);
        // 1 liked + 1 owned + 900 collected - 1 duplicate = 901 unique playlists.
        expect(firstPage.total).toBe(901);
        expect(firstPage.items[0].id).toBe('9001');
        expect(firstPage.items[1].id).toBe('9002');
        expect(firstPage.items[2].id).toBe('1');

        const callsAfterFirst = request.mock.calls.length;
        expect(callsAfterFirst).toBe(9);

        // Subsequent offset > 0 within 60s reuses the cached snapshot without issuing network requests.
        const laterPage = await bodianLibrary.getUserPlaylists('100', 50, 851);
        expect(request).toHaveBeenCalledTimes(callsAfterFirst);
        expect(laterPage.items).toHaveLength(50);
        expect(laterPage.items[laterPage.items.length - 1].id).toBe('900');
        expect(laterPage.hasMore).toBe(false);
    });

    it('falls back to serial pagination when a mixed collected page is empty and jumps cursor non-uniformly', async () => {
        const requestedOffsets: number[] = [];
        const makeCollected = (startId: number, count: number) => Array.from(
            { length: count },
            (_, idx) => ({ id: startId + idx, name: `P${startId + idx}`, sourceType: 4 }),
        );

        request.mockImplementation(async (_op: string, params?: Record<string, unknown>) => {
            const offset = typeof params?.offset === 'number' ? params.offset : 0;
            requestedOffsets.push(offset);
            if (offset === 0) {
                return {
                    liked: {},
                    owned: { playLists: [] },
                    collected: { playLists: makeCollected(1, 100), total: 600, bodianPagination: { nextOffset: 100, hasMore: true } },
                };
            }
            if (offset === 100) {
                // Album-only mixed page: empty playLists but cursor jumps non-uniformly to 260.
                return {
                    liked: {},
                    owned: { playLists: [] },
                    collected: { playLists: [], total: 600, bodianPagination: { nextOffset: 260, hasMore: true } },
                };
            }
            if (offset === 260) {
                return {
                    liked: {},
                    owned: { playLists: [] },
                    collected: { playLists: makeCollected(261, 20), total: 600, bodianPagination: { nextOffset: 280, hasMore: false } },
                };
            }
            // Speculative concurrent pages (200/300/400) that may be in flight before offset=100 stops them.
            return {
                liked: {},
                owned: { playLists: [] },
                collected: { playLists: makeCollected(offset + 1, 100), total: 600, bodianPagination: { nextOffset: offset + 100, hasMore: true } },
            };
        });

        const result = await bodianLibrary.getUserPlaylists('100', 200, 0);
        expect(requestedOffsets).toContain(260);
        expect(result.total).toBe(120);
        expect(result.items.slice(0, 100).map(item => item.id)).toEqual(Array.from({ length: 100 }, (_, i) => String(i + 1)));
        expect(result.items.slice(100).map(item => item.id)).toEqual(Array.from({ length: 20 }, (_, i) => String(261 + i)));
    });

    it('stops at the hard 20-page limit when an abnormal playlist cursor keeps advancing', async () => {
        const requestedOffsets: number[] = [];
        request.mockImplementation(async (_op: string, params?: Record<string, unknown>) => {
            const offset = typeof params?.offset === 'number' ? params.offset : 0;
            requestedOffsets.push(offset);
            return {
                liked: {},
                owned: { playLists: [] },
                collected: {
                    playLists: [],
                    bodianPagination: { nextOffset: offset + 100, hasMore: true },
                },
            };
        });

        const serialCapped = await bodianLibrary.getUserPlaylists('100', 50, 0);
        expect(serialCapped.items).toEqual([]);
        expect(requestedOffsets).toHaveLength(20);

        // Concurrent path with huge total also respects the 20-page cap.
        request.mockReset();
        clearBodianLibraryCache();
        requestedOffsets.length = 0;
        request.mockImplementation(async (_op: string, params?: Record<string, unknown>) => {
            const offset = typeof params?.offset === 'number' ? params.offset : 0;
            requestedOffsets.push(offset);
            return {
                liked: {},
                owned: { playLists: [] },
                collected: {
                    playLists: Array.from({ length: 100 }, (_, idx) => ({ id: offset + idx + 1, name: `C${offset + idx + 1}`, sourceType: 4 })),
                    total: 5000,
                },
            };
        });

        const concurrentCapped = await bodianLibrary.getUserPlaylists('100', 50, 0);
        expect(concurrentCapped.total).toBe(2000);
        expect(requestedOffsets).toHaveLength(20);
    });
});
