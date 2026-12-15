import { useEffect } from 'react';
import { create } from 'zustand';
import { omni } from '../../services/onlineMusic/omni';
import type { ProviderExploreItem, ProviderExploreItemsPage } from '../../types/onlineMusic';

// Preserve the visible Music Feed across home/player transitions. Latest reads only prepend genuinely
// new provider entries; cursor reads only append older entries. Neither operation supplies playback.
export const MUSIC_FEED_SECTION = 'bandcamp-music-feed';
export const DISCOVER_SECTION = 'bandcamp-discover';
export const DISCOVER_START = 'disc:';
const FEED_START = 'mf:';

type Release = Extract<ProviderExploreItem, { kind: 'collection' }>;

export interface MusicFeedSnapshot {
    items: Release[];
    cursor?: string;
}

type FailedRead = 'initial' | 'latest' | 'next';

export interface MusicFeedState {
    owner: string | null;
    items: Release[];
    cursor?: string;
    status: 'idle' | 'loading' | 'ready' | 'error';
    failedRead?: FailedRead;
    isRefreshing: boolean;
    isLoadingMore: boolean;
    moreError: boolean;
    reachedEnd: boolean;
    refreshNotice: 'new' | 'unchanged' | null;
}

const initialState = (owner: string | null): MusicFeedState => ({
    owner,
    items: [],
    status: 'idle',
    isRefreshing: false,
    isLoadingMore: false,
    moreError: false,
    reachedEnd: false,
    refreshNotice: null,
});

const useFeedSession = create<MusicFeedState>(() => initialState(null));
let sessionGeneration = 0;
let latestReadGeneration = 0;
let nextReadGeneration = 0;

export const currentMusicFeedOwner = () => useFeedSession.getState().owner;

const resetOwner = (owner: string | null) => {
    if (useFeedSession.getState().owner === owner) return;
    sessionGeneration += 1;
    latestReadGeneration += 1;
    nextReadGeneration += 1;
    useFeedSession.setState(initialState(owner), true);
};

const releaseKey = (entry: Release): string => (
    `${entry.collection.providerId ?? ''}:${entry.collection.type}:${String(entry.collection.id)}`
);

/** Provider order is authoritative; existing entries keep their original objects and position. */
export const mergeUniqueMusicReleases = (...groups: readonly Release[][]): Release[] => {
    const seen = new Set<string>();
    const merged: Release[] = [];
    for (const group of groups) {
        for (const entry of group) {
            if (entry.kind !== 'collection') continue;
            const key = releaseKey(entry);
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push(entry);
        }
    }
    return merged;
};

/** Reads one older page without changing the input snapshot; a repeated cursor is the end. */
export const readOlderMusicFeedPage = async (
    previous: MusicFeedSnapshot,
    read: (cursor: string) => Promise<ProviderExploreItemsPage>,
): Promise<MusicFeedSnapshot> => {
    const items = mergeUniqueMusicReleases(previous.items);
    if (!previous.cursor) return { items };
    const page = await read(previous.cursor);
    const nextCursor = page.moreCursor && page.moreCursor !== previous.cursor ? page.moreCursor : undefined;
    return {
        items: mergeUniqueMusicReleases(items, page.items.filter(
            (entry): entry is Release => entry.kind === 'collection',
        )),
        ...(nextCursor ? { cursor: nextCursor } : {}),
    };
};

/**
 * Re-reads latest pages until the known feed is reached. No new entries means no state merge at all;
 * pagination never changes the continuation cursor already held by the visible session.
 */
export const readLatestMusicFeed = async (
    previous: MusicFeedSnapshot,
    read: (cursor: string) => Promise<ProviderExploreItemsPage>,
): Promise<Release[]> => {
    const known = new Set(previous.items.map(releaseKey));
    const latest: Release[] = [];
    const visited = new Set<string>();
    let cursor: string | undefined = FEED_START;
    while (cursor && !visited.has(cursor)) {
        visited.add(cursor);
        const page = await read(cursor);
        const newEntries = page.items.filter(
            (entry): entry is Release => entry.kind === 'collection' && !known.has(releaseKey(entry)),
        );
        latest.push(...newEntries);
        const overlaps = page.items.some(entry => entry.kind === 'collection' && known.has(releaseKey(entry)));
        if (previous.items.length === 0 && newEntries.length > 0) {
            return mergeUniqueMusicReleases(latest);
        }
        if (overlaps || !page.moreCursor) break;
        cursor = page.moreCursor;
    }
    return mergeUniqueMusicReleases(latest);
};

const readPage = (generation: number, cursor: string) => {
    if (generation !== sessionGeneration) throw new Error('Music Feed session changed');
    return omni.getProviderExploreSectionItems('bandcamp', cursor);
};

export const initializeMusicFeed = async () => {
    const before = useFeedSession.getState();
    if (!before.owner || before.status === 'loading' || before.status === 'ready') return;
    const generation = sessionGeneration;
    useFeedSession.setState({ status: 'loading', failedRead: undefined });
    try {
        const page = await readPage(generation, FEED_START);
        if (generation !== sessionGeneration || useFeedSession.getState().owner !== before.owner) return;
        const items = mergeUniqueMusicReleases(page.items.filter(
            (entry): entry is Release => entry.kind === 'collection',
        ));
        useFeedSession.setState({
            items,
            ...(page.moreCursor ? { cursor: page.moreCursor } : {}),
            status: 'ready',
            reachedEnd: !page.moreCursor,
        });
    } catch (error) {
        if (generation !== sessionGeneration) return;
        console.warn('[AndroidStreaming] Music Feed initial read failed', error);
        useFeedSession.setState({ status: 'error', failedRead: 'initial' });
    }
};

export const refreshMusicFeed = async () => {
    const before = useFeedSession.getState();
    if (!before.owner || before.isRefreshing || before.status === 'loading') return;
    if (before.status === 'idle' || (before.status === 'error' && !before.items.length)) {
        await initializeMusicFeed();
        return;
    }
    const generation = sessionGeneration;
    const read = ++latestReadGeneration;
    const failedRead = before.failedRead === 'initial' ? undefined : before.failedRead;
    useFeedSession.setState({ isRefreshing: true, failedRead, refreshNotice: null });
    try {
        const latest = await readLatestMusicFeed(before, cursor => readPage(generation, cursor));
        if (generation !== sessionGeneration || read !== latestReadGeneration) return;
        useFeedSession.setState(current => ({
            items: latest.length ? mergeUniqueMusicReleases(latest, current.items) : current.items,
            isRefreshing: false,
            status: 'ready',
            failedRead: undefined,
            refreshNotice: latest.length ? 'new' : 'unchanged',
        }));
    } catch (error) {
        if (generation !== sessionGeneration || read !== latestReadGeneration) return;
        console.warn('[AndroidStreaming] Music Feed refresh failed', error);
        useFeedSession.setState({ isRefreshing: false, failedRead: 'latest', refreshNotice: null });
    }
};

export const loadMoreMusicFeed = async () => {
    const before = useFeedSession.getState();
    if (!before.owner || !before.cursor || before.status !== 'ready' || before.isLoadingMore || before.moreError) return;
    const generation = sessionGeneration;
    const read = ++nextReadGeneration;
    const cursor = before.cursor;
    useFeedSession.setState({ isLoadingMore: true });
    try {
        const page = await readOlderMusicFeedPage(before, requested => readPage(generation, requested));
        if (generation !== sessionGeneration || read !== nextReadGeneration) return;
        useFeedSession.setState(current => {
            if (current.cursor !== cursor) return { isLoadingMore: false };
            const items = mergeUniqueMusicReleases(current.items, page.items);
            return {
                items,
                ...(page.cursor ? { cursor: page.cursor } : { cursor: undefined }),
                isLoadingMore: false,
                reachedEnd: !page.cursor,
            };
        });
    } catch (error) {
        if (generation !== sessionGeneration || read !== nextReadGeneration) return;
        console.warn('[AndroidStreaming] Music Feed older page failed', error);
        useFeedSession.setState({ isLoadingMore: false, moreError: true });
    }
};

export const retryMusicFeed = async () => {
    const before = useFeedSession.getState();
    if (before.moreError) {
        useFeedSession.setState({ moreError: false });
        await loadMoreMusicFeed();
        return;
    }
    if (before.failedRead === 'latest') await refreshMusicFeed();
    else await initializeMusicFeed();
};

export const useBandcampMusicFeed = (owner: string | null, active: boolean) => {
    const state = useFeedSession();
    useEffect(() => {
        if (useFeedSession.getState().owner !== owner) resetOwner(owner);
        if (active && owner && useFeedSession.getState().status === 'idle') {
            void initializeMusicFeed();
        }
    }, [active, owner]);
    if (!owner || state.owner !== owner) return null;
    return state;
};
