import type { FoliumSourceCollection, FoliumSourceLibrary } from '@folia/folium';
import { asRecord, fetchPagesConcurrently, readText } from '@folia/folium-source-kit';
import { asBodianCursor, bodianPage, bodianRecord, normalizeBodianCollection } from './bodianNormalize';
import { bodianError, requestBodian } from './bodianTransport';

// sources/bodian/client/bodianLibrary.ts

const BODIAN_LIKED_PAGE_SIZE = 100;
const BODIAN_LIKED_FETCH_CONCURRENCY = 4;
const BODIAN_PLAYLIST_PAGE_SIZE = 100;
const BODIAN_PLAYLIST_MAX_PAGES = 20;
const BODIAN_PLAYLIST_FETCH_CONCURRENCY = 4;

const appendBodianLikedIds = (ids: Set<string>, list: unknown[]): boolean => {
    const previousCount = ids.size;
    for (const item of list) {
        const entry = asRecord(item);
        if (entry?.id != null) ids.add(readText(entry.id));
    }
    return ids.size > previousCount;
};

const playlistPages = new Map<string, { at: number; items: FoliumSourceCollection[] }>();
export const clearBodianLibraryCache = () => playlistPages.clear();

// Empty collections are represented as {} or []; populated collections use a named list field.
export function bodianCollectionItems(data: unknown, field: string): unknown[] {
    if (Array.isArray(data)) return data;
    const record = asRecord(data);
    if (record) {
        if (Object.keys(record).length === 0) return [];
        const list = record[field];
        if (Array.isArray(list)) return list;
    }
    throw bodianError('invalid-response', `Bodian ${field} is missing`);
}

async function allPlaylists(userId: string): Promise<FoliumSourceCollection[]> {
    const items: FoliumSourceCollection[] = [];
    const seen = new Set<string>();

    const parseCollectedPage = (data: ReturnType<typeof bodianRecord>, pageOffset: number) => {
        const collected = bodianCollectionItems(data.collected, 'playLists')
            .map(raw => normalizeBodianCollection({ ...bodianRecord(raw), isOwned: false }));
        const collectedRecord = asRecord(data.collected);
        const page = bodianPage(
            collected,
            collectedRecord?.total,
            pageOffset,
            BODIAN_PLAYLIST_PAGE_SIZE,
            asBodianCursor(collectedRecord?.bodianPagination),
        );
        return { collected, page };
    };

    const fetchCollectedPage = async (pageOffset: number) => {
        const data = bodianRecord(await requestBodian('user_playlists', { limit: BODIAN_PLAYLIST_PAGE_SIZE, offset: pageOffset }));
        return parseCollectedPage(data, pageOffset);
    };

    const appendCollected = (collected: FoliumSourceCollection[]): boolean => {
        const previousCount = seen.size;
        collected.forEach(item => seen.add(`${readText(item.data?.source)}:${item.id}`));
        items.push(...collected);
        // A mixed upstream page may contain only albums; its filtered playlist page is empty but still advances.
        return collected.length === 0 || seen.size > previousCount;
    };

    const firstData = bodianRecord(await requestBodian('user_playlists', { limit: BODIAN_PLAYLIST_PAGE_SIZE, offset: 0 }));
    const liked = asRecord(firstData.liked);
    if (liked?.id) items.push(normalizeBodianCollection({ ...liked, isOwned: true, isLiked: true }));
    items.push(...bodianCollectionItems(firstData.owned, 'playLists').map(raw => normalizeBodianCollection({ ...bodianRecord(raw), isOwned: true })));

    const first = parseCollectedPage(firstData, 0);
    const firstProgressed = appendCollected(first.collected);
    let pagesFetched = 1;
    let offset = first.page.nextOffset;
    let finished = !first.page.hasMore || first.page.nextOffset <= 0 || !firstProgressed;

    if (
        !finished
        && first.page.total !== undefined
        && first.page.nextOffset === BODIAN_PLAYLIST_PAGE_SIZE
        && pagesFetched < BODIAN_PLAYLIST_MAX_PAGES
    ) {
        const remainingOffsets: number[] = [];
        for (
            let next = BODIAN_PLAYLIST_PAGE_SIZE;
            next < first.page.total && remainingOffsets.length < BODIAN_PLAYLIST_MAX_PAGES - pagesFetched;
            next += BODIAN_PLAYLIST_PAGE_SIZE
        ) {
            remainingOffsets.push(next);
        }
        if (remainingOffsets.length > 0) {
            const fetched = await fetchPagesConcurrently(
                remainingOffsets,
                pageOffset => fetchCollectedPage(pageOffset),
                {
                    concurrency: BODIAN_PLAYLIST_FETCH_CONCURRENCY,
                    shouldStop: ({ collected, page }, pageOffset) => (
                        collected.length === 0
                        || !page.hasMore
                        || page.nextOffset <= pageOffset
                        || page.nextOffset !== pageOffset + BODIAN_PLAYLIST_PAGE_SIZE
                    ),
                },
            );
            for (let i = 0; i < fetched.pages.length; i += 1) {
                const pageOffset = remainingOffsets[i];
                const { collected, page } = fetched.pages[i];
                pagesFetched += 1;
                const progressed = appendCollected(collected);
                if (!page.hasMore || page.nextOffset <= pageOffset || !progressed) {
                    finished = true;
                    break;
                }
                offset = page.nextOffset;
                if (collected.length === 0 || page.nextOffset !== pageOffset + BODIAN_PLAYLIST_PAGE_SIZE) {
                    break;
                }
            }
        }
    }

    while (!finished && pagesFetched < BODIAN_PLAYLIST_MAX_PAGES) {
        const { collected, page } = await fetchCollectedPage(offset);
        pagesFetched += 1;
        const progressed = appendCollected(collected);
        if (!page.hasMore || page.nextOffset <= offset || !progressed) break;
        offset = page.nextOffset;
    }

    const unique = [...new Map(items.map(item => [`${readText(item.data?.source)}:${item.id}`, item])).values()];
    playlistPages.set(userId, { at: Date.now(), items: unique });
    return unique;
}

export const bodianLibrary: FoliumSourceLibrary = {
    async getUserPlaylists(userId, limit, offset) {
        const cached = playlistPages.get(userId);
        const items = offset > 0 && cached && Date.now() - cached.at < 60_000 ? cached.items : await allPlaylists(userId);
        return bodianPage(items.slice(offset, offset + limit), items.length, offset, limit);
    },
    async getUserAlbums(_userId, limit, offset) {
        const raw = await requestBodian('user_albums', { limit, offset });
        const data = bodianRecord(raw);
        const items = bodianCollectionItems(raw, 'albumList').map(item => normalizeBodianCollection(item, 'album'));
        return bodianPage(items, data.total, offset, limit, asBodianCursor(data.bodianPagination));
    },
    async getLikedSongIds() {
        const fetchPage = async (pageOffset: number) => {
            const data = bodianRecord(await requestBodian('liked_songs', { limit: BODIAN_LIKED_PAGE_SIZE, offset: pageOffset }));
            if (!Array.isArray(data.list)) throw bodianError('invalid-response', 'Bodian liked songs are missing');
            const page = bodianPage(data.list, data.total, pageOffset, BODIAN_LIKED_PAGE_SIZE, asBodianCursor(data.bodianPagination));
            return { list: data.list, page };
        };

        const ids = new Set<string>();
        const first = await fetchPage(0);
        const firstAdded = appendBodianLikedIds(ids, first.list);
        // Whole where the list ends and is not short of Bodian's own count of it. Where the
        // reading stops for another reason, songs past that point may be liked too.
        let whole = !first.page.hasMore && (first.page.total === undefined || first.page.nextOffset >= first.page.total);
        if (!first.page.hasMore || first.page.nextOffset <= 0 || !firstAdded) {
            return { ids: [...ids], whole };
        }

        let offset = first.page.nextOffset;
        let finished = false;

        if (first.page.total !== undefined && first.page.nextOffset === BODIAN_LIKED_PAGE_SIZE) {
            const remainingOffsets: number[] = [];
            for (let next = BODIAN_LIKED_PAGE_SIZE; next < first.page.total; next += BODIAN_LIKED_PAGE_SIZE) {
                remainingOffsets.push(next);
            }
            if (remainingOffsets.length > 0) {
                const fetched = await fetchPagesConcurrently(
                    remainingOffsets,
                    pageOffset => fetchPage(pageOffset),
                    {
                        concurrency: BODIAN_LIKED_FETCH_CONCURRENCY,
                        shouldStop: ({ list, page }, pageOffset) => (
                            list.length === 0
                            || !page.hasMore
                            || page.nextOffset <= pageOffset
                            || page.nextOffset !== pageOffset + BODIAN_LIKED_PAGE_SIZE
                        ),
                    },
                );
                for (let i = 0; i < fetched.pages.length; i += 1) {
                    const pageOffset = remainingOffsets[i];
                    const { list, page } = fetched.pages[i];
                    const added = appendBodianLikedIds(ids, list);
                    whole = !page.hasMore && (page.total === undefined || page.nextOffset >= page.total);
                    if (!page.hasMore || page.nextOffset <= pageOffset || !added) {
                        finished = true;
                        break;
                    }
                    offset = page.nextOffset;
                    if (page.nextOffset !== pageOffset + BODIAN_LIKED_PAGE_SIZE) {
                        break;
                    }
                }
            }
        }

        while (!finished) {
            const { list, page } = await fetchPage(offset);
            const added = appendBodianLikedIds(ids, list);
            whole = !page.hasMore && (page.total === undefined || page.nextOffset >= page.total);
            if (!page.hasMore || page.nextOffset <= offset || !added) break;
            offset = page.nextOffset;
        }
        return { ids: [...ids], whole };
    },
    // Bodian's own count of the liked list, from the first request of the read above. It can be
    // more than the ids that read brings: a page may leave out songs that are no longer available.
    async getLikedSongCount() {
        const data = asRecord(await requestBodian('liked_songs', { limit: 100, offset: 0 }));
        return bodianPage([], data?.total, 0, 100).total ?? null;
    },
};
