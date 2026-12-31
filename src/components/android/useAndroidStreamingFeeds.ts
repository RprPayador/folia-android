import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { UnifiedSong } from '../../types';
import type {
    OnlineProviderId,
    ProviderAccountSummary,
    ProviderCollection,
    ProviderExploreItem,
    ProviderExploreSection,
    ProviderMark,
    ProviderPage,
} from '../../types/onlineMusic';
import { mergeUniqueByKey, resolveNextSectionCursor } from '../../services/onlineMusic/exploreCursor';
import { omni } from '../../services/onlineMusic/omni';
import { getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import type { AndroidStreamingSubTab } from './androidUiStore';
import { DISCOVER_SECTION, DISCOVER_START, MUSIC_FEED_SECTION, refreshMusicFeed, useBandcampMusicFeed } from './useBandcampMusicFeed';

// Multi-source data loader for the Android Streaming view: fetches playlists, saved albums/Collection/Wishlist,
// and per-source recommended / Music Feed / Discover sections concurrently without mutating activeProviderId.

export const ANDROID_ALBUMS_PAGE_SIZE = 60;

export interface StreamingCardItem {
    collection: ProviderCollection;
    providerId: OnlineProviderId;
    providerLabel: string;
    providerMark: ProviderMark;
    subtitle: string;
    groupTag?: 'collection' | 'wishlist' | 'album' | 'track' | 'playlist' | 'likes' | 'daily';
}

/** One song of an explore section (e.g. SoundCloud's `soundcloud-feed`), kept in feed order. */
export interface StreamingSongItem {
    song: UnifiedSong;
    subtitle?: string;
    wideCoverUrl?: string;
}

export interface StreamingSectionBlock {
    id: string;
    providerId: OnlineProviderId;
    providerLabel: string;
    providerMark: ProviderMark;
    providerAvatarUrl?: string;
    title: string;
    subtitle?: string;
    items: StreamingCardItem[];
    /** Song entries of an explore section, rendered as a compact track list (never inside playlists/albums tabs). */
    songs?: StreamingSongItem[];
    /** Authoritative total count when reported by the provider (falls back to items.length in UI). */
    totalCount?: number;
    /** Whether additional pages can be loaded for this section. */
    hasMore?: boolean;
    /** Identifies which pagination loader backs this section. */
    paginationKind?: 'albums' | 'explore';
    isLoading: boolean;
    needsSignIn: boolean;
    signedIn: boolean;
    error: boolean;
    moreCursor?: string;
    isLoadingMore?: boolean;
    /** True while this platform's feed is being re-read from its own refresh button. */
    isRefreshing?: boolean;
    batchAction?: 'latest' | 'retry';
    reachedEnd?: boolean;
    refreshNotice?: 'new' | 'unchanged' | null;
    moreError?: boolean;
}

export interface ProviderAlbumFeedState {
    status: 'idle' | 'loading' | 'ready' | 'error';
    ownerKey: string;
    albums: ProviderCollection[];
    total?: number;
    hasMore: boolean;
    nextOffset: number;
    isLoadingMore: boolean;
}

interface ProviderRecFeedState {
    status: 'idle' | 'loading' | 'ready' | 'error';
    ownerKey: string;
    recommendedSections: Array<{
        id: string;
        title: string;
        items: StreamingCardItem[];
        songs: StreamingSongItem[];
        moreCursor?: string;
        reachedEnd?: boolean;
        moreError?: boolean;
    }>;
    loadingMoreSectionIds: string[];
}

const albumCollectionKey = (col: ProviderCollection): string => (
    `${col.providerId ?? ''}:${col.type}:${col.id}`
);

const readGroupTotal = (items: readonly ProviderCollection[]): number | undefined => {
    let best: number | undefined;
    for (const item of items) {
        const raw = item.providerData?.collectionGroupTotal;
        const num = typeof raw === 'number' ? raw : Number(raw);
        if (Number.isFinite(num) && num > 0) {
            best = best !== undefined ? Math.max(best, num) : num;
        }
    }
    return best;
};

/**
 * Merges a newly fetched album page into existing per-provider pagination state while deduplicating
 * overlapping items and preserving an earlier positive `total` when later pages omit `count`.
 */
export const mergeProviderAlbumPage = (
    existing: ProviderAlbumFeedState | undefined,
    ownerKey: string,
    page: ProviderPage<ProviderCollection>,
    append: boolean,
): ProviderAlbumFeedState => {
    const baseAlbums = append && existing && existing.ownerKey === ownerKey ? existing.albums : [];
    const seen = new Set<string>(baseAlbums.map(albumCollectionKey));
    const added: ProviderCollection[] = [];
    for (const item of page.items) {
        const key = albumCollectionKey(item);
        if (seen.has(key)) continue;
        seen.add(key);
        added.push(item);
    }

    const mergedAlbums = append ? [...baseAlbums, ...added] : added;
    const prevTotal = append && existing && existing.ownerKey === ownerKey ? existing.total : undefined;
    const incomingTotal = typeof page.total === 'number' && Number.isFinite(page.total) ? page.total : undefined;
    let total: number | undefined;
    if (incomingTotal !== undefined && incomingTotal > 0) {
        total = Math.max(prevTotal ?? 0, incomingTotal, mergedAlbums.length);
    } else if (prevTotal !== undefined && prevTotal > 0) {
        total = Math.max(prevTotal, mergedAlbums.length);
    } else if (!append && incomingTotal === 0) {
        total = 0;
    }

    const prevOffset = append && existing && existing.ownerKey === ownerKey ? existing.nextOffset : 0;
    const nextOffset = typeof page.nextOffset === 'number' && Number.isFinite(page.nextOffset) && page.nextOffset > prevOffset
        ? page.nextOffset
        : prevOffset + page.items.length;

    const hasMore = Boolean(page.hasMore)
        && nextOffset > prevOffset
        && (total === undefined || mergedAlbums.length < total);

    return {
        status: 'ready',
        ownerKey,
        albums: mergedAlbums,
        ...(total !== undefined ? { total } : {}),
        hasMore,
        nextOffset,
        isLoadingMore: false,
    };
};

const DEFAULT_MARK: ProviderMark = { letter: 'S', color: '#71717a' };

const markForProvider = (providerId: OnlineProviderId, label: string): ProviderMark => (
    omni.getProviderMark(providerId) ?? {
        letter: (label || providerId).slice(0, 1).toUpperCase() || DEFAULT_MARK.letter,
        color: DEFAULT_MARK.color,
    }
);

const labelForProvider = (provider: ProviderAccountSummary): string => (
    provider.shortName || provider.displayName || omni.getProviderLabel(provider.providerId)
);

const inferGroupTag = (collection: ProviderCollection): StreamingCardItem['groupTag'] => {
    const rawGroup = collection.providerData?.collectionGroup;
    if (rawGroup === 'collection') return 'collection';
    if (rawGroup === 'wishlist') return 'wishlist';
    if (collection.providerData?.collectionKind === 'likes') return 'likes';
    if (collection.type === 'daily_recommendations') return 'daily';
    if (collection.type === 'playlist') return 'playlist';
    if (collection.providerData?.itemType === 'track') return 'track';
    return 'album';
};

/**
 * The order the owner reads SoundCloud's recommendations in: one Mix row first (Daily Drops / Weekly Wave /
 * Made for you merged by the source), then More of what you like, Albums for you, Liked by, Your discoveries,
 * and the activity Feed last. The source returns the sections in its own order; the app fixes the reading order here.
 */
export const SOUNDCLOUD_EXPLORE_SECTION_ORDER = [
    'sc-sel-mix',
    'sc-sel-more-of-what-you-like',
    'sc-sel-albums-for-you',
    'sc-sel-liked-by',
    'sc-sel-your-discoveries',
    'soundcloud-feed',
] as const;

/** Sorts SoundCloud's curated sections into the reading order above; unknown sections keep their relative place at the end. */
export const orderSoundCloudExploreSections = <T extends { id: string }>(sections: readonly T[]): T[] => {
    const rank = (id: string): number => {
        const index = (SOUNDCLOUD_EXPLORE_SECTION_ORDER as readonly string[]).indexOf(id);
        return index === -1 ? SOUNDCLOUD_EXPLORE_SECTION_ORDER.length : index;
    };
    return sections
        .map((section, index) => ({ section, index, rank: rank(section.id) }))
        .sort((a, b) => (a.rank - b.rank) || (a.index - b.index))
        .map(row => row.section);
};

/** Splits one explore section's entries into collection cards and song rows; neither kind is dropped. */
export const splitExploreSectionEntries = (
    entries: readonly ProviderExploreItem[],
    providerId: OnlineProviderId,
    providerLabel: string,
    providerMark: ProviderMark,
): { items: StreamingCardItem[]; songs: StreamingSongItem[] } => {
    const items: StreamingCardItem[] = [];
    const songs: StreamingSongItem[] = [];
    for (const entry of entries) {
        if (entry.kind === 'collection') {
            items.push({
                collection: entry.collection,
                providerId,
                providerLabel,
                providerMark,
                subtitle: entry.subtitle
                    || entry.collection.description
                    || entry.collection.artists?.map(a => a.name).filter(Boolean).join(', ')
                    || '',
                groupTag: inferGroupTag(entry.collection),
            });
            continue;
        }
        songs.push({
            song: entry.song,
            ...(entry.subtitle ? { subtitle: entry.subtitle } : {}),
            ...(entry.wideCoverUrl ? { wideCoverUrl: entry.wideCoverUrl } : {}),
        });
    }
    return { items, songs };
};

export interface ExploreSectionBlocksInput {
    providerId: OnlineProviderId;
    providerLabel: string;
    providerMark: ProviderMark;
    sections: readonly ProviderExploreSection[];
    fallbackTitle: string;
}

/**
 * Turns a provider's explore page into streaming section blocks: collection entries stay cards, song entries
 * (SoundCloud's Feed) stay songs, and SoundCloud's curated sections are reordered for reading.
 */
export const buildExploreSectionBlocks = ({
    providerId,
    providerLabel,
    providerMark,
    sections,
    fallbackTitle,
}: ExploreSectionBlocksInput): Array<{
    id: string;
    title: string;
    items: StreamingCardItem[];
    songs: StreamingSongItem[];
    moreCursor?: string;
}> => {
    const ordered = providerId === 'soundcloud' ? orderSoundCloudExploreSections(sections) : sections;
    return ordered.map(section => {
        const { items, songs } = splitExploreSectionEntries(section.items, providerId, providerLabel, providerMark);
        return {
            id: section.id,
            title: section.title || fallbackTitle,
            items,
            songs,
            ...(section.moreCursor ? { moreCursor: section.moreCursor } : {}),
        };
    });
};

/**
 * Resolves playlists belonging strictly to one streaming provider without leaking another provider's
 * fallback playlists into signed-out or empty sources.
 */
export const resolveProviderPlaylistCollections = (
    provider: Pick<ProviderAccountSummary, 'providerId' | 'user' | 'collections'>,
    fallbackPlaylists: readonly ProviderCollection[],
): readonly ProviderCollection[] => {
    if (!provider.user) return [];
    if (provider.collections.length > 0) return provider.collections;
    return fallbackPlaylists.filter(item => item.providerId === provider.providerId);
};

export interface UseAndroidStreamingFeedsOptions {
    enabled: boolean;
    activeSubTab: AndroidStreamingSubTab;
    providers: readonly ProviderAccountSummary[];
    selectedSourceIds: readonly OnlineProviderId[];
    fallbackPlaylists: readonly ProviderCollection[];
}

export const useAndroidStreamingFeeds = ({
    enabled,
    activeSubTab,
    providers,
    selectedSourceIds,
    fallbackPlaylists,
}: UseAndroidStreamingFeedsOptions) => {
    const { t } = useTranslation();
    const [albumStates, setAlbumStates] = useState<Record<string, ProviderAlbumFeedState>>({});
    const [recStates, setRecStates] = useState<Partial<Record<string, ProviderRecFeedState>>>({});
    const [refreshingProviders, setRefreshingProviders] = useState<Record<string, boolean>>({});
    const [refreshEpoch, setRefreshEpoch] = useState(0);
    const generationRef = useRef<Record<string, number>>({});
    const recommendationKeys = useRef(new Map<OnlineProviderId, string>());
    const albumStatesRef = useRef<Record<string, ProviderAlbumFeedState>>({});
    const loadingMoreAlbumsRef = useRef<Set<string>>(new Set());
    const inFlightSectionKeysRef = useRef<Set<string>>(new Set());

    const clearProviderInFlightSections = useCallback((providerId: OnlineProviderId) => {
        const prefix = `${providerId}:`;
        for (const inFlightKey of Array.from(inFlightSectionKeysRef.current)) {
            if (inFlightKey.startsWith(prefix)) {
                inFlightSectionKeysRef.current.delete(inFlightKey);
            }
        }
    }, []);

    albumStatesRef.current = albumStates;

    const selectedProviders = useMemo(() => (
        selectedSourceIds
            .map(id => providers.find(row => row.providerId === id))
            .filter((row): row is ProviderAccountSummary => Boolean(row))
    ), [providers, selectedSourceIds]);

    const fanId = providers.find(row => row.providerId === 'bandcamp')?.user?.id;
    const readingMusicFeed = enabled && activeSubTab === 'recommended' && selectedSourceIds.includes('bandcamp');
    const musicFeed = useBandcampMusicFeed(fanId == null ? null : String(fanId), readingMusicFeed);

    const supportsPlaylists = useMemo(() => (
        selectedProviders.some(row => {
            try {
                return omni.getProviderCapabilities(row.providerId).playlists;
            } catch {
                return false;
            }
        })
    ), [selectedProviders]);

    const loadProviderAlbums = useCallback(async (provider: ProviderAccountSummary, force: boolean) => {
        const providerId = provider.providerId;
        const userId = provider.user?.id;
        if (userId === undefined || userId === null) {
            loadingMoreAlbumsRef.current.delete(providerId);
            setAlbumStates(prev => ({
                ...prev,
                [providerId]: {
                    status: 'idle',
                    ownerKey: '',
                    albums: [],
                    hasMore: false,
                    nextOffset: 0,
                    isLoadingMore: false,
                },
            }));
            return;
        }
        const ownerKey = `${providerId}:${String(userId)}:${refreshEpoch}`;
        let shouldSkip = false;
        setAlbumStates(prev => {
            const existing = prev[providerId];
            if (!force && existing && existing.ownerKey === ownerKey && (existing.status === 'loading' || existing.status === 'ready')) {
                shouldSkip = true;
                return prev;
            }
            const keepExisting = existing?.ownerKey === ownerKey;
            return {
                ...prev,
                [providerId]: {
                    status: 'loading',
                    ownerKey,
                    albums: keepExisting ? existing.albums : [],
                    ...(keepExisting && existing.total !== undefined ? { total: existing.total } : {}),
                    hasMore: keepExisting ? existing.hasMore : false,
                    nextOffset: keepExisting ? existing.nextOffset : 0,
                    isLoadingMore: false,
                },
            };
        });
        if (shouldSkip) return;

        loadingMoreAlbumsRef.current.delete(providerId);
        const key = `albums:${providerId}`;
        const gen = (generationRef.current[key] ?? 0) + 1;
        generationRef.current[key] = gen;

        try {
            const page = await omni.getProviderUserAlbums(providerId, userId, { limit: ANDROID_ALBUMS_PAGE_SIZE, offset: 0 });
            if (generationRef.current[key] !== gen) return;
            setAlbumStates(prev => ({
                ...prev,
                [providerId]: mergeProviderAlbumPage(prev[providerId], ownerKey, page, false),
            }));
        } catch (error) {
            console.warn('[AndroidStreaming] Failed to load provider albums', { providerId }, error);
            if (generationRef.current[key] !== gen) return;
            setAlbumStates(prev => ({
                ...prev,
                [providerId]: {
                    status: 'error',
                    ownerKey,
                    albums: [],
                    hasMore: false,
                    nextOffset: 0,
                    isLoadingMore: false,
                },
            }));
        }
    }, [refreshEpoch]);

    const loadMoreProviderAlbums = useCallback(async (providerId: OnlineProviderId) => {
        const provider = selectedProviders.find(row => row.providerId === providerId);
        const userId = provider?.user?.id;
        if (userId === undefined || userId === null) return;

        const existing = albumStatesRef.current[providerId];
        if (!existing || existing.status !== 'ready' || !existing.hasMore || existing.isLoadingMore) return;
        if (loadingMoreAlbumsRef.current.has(providerId)) return;

        loadingMoreAlbumsRef.current.add(providerId);
        const key = `albums:${providerId}`;
        const gen = generationRef.current[key] ?? 0;
        const ownerKey = existing.ownerKey;
        const offset = existing.nextOffset;

        setAlbumStates(prev => {
            const cur = prev[providerId];
            if (!cur || cur.ownerKey !== ownerKey) return prev;
            return { ...prev, [providerId]: { ...cur, isLoadingMore: true } };
        });

        try {
            const page = await omni.getProviderUserAlbums(providerId, userId, {
                limit: ANDROID_ALBUMS_PAGE_SIZE,
                offset,
            });
            if (generationRef.current[key] !== gen) return;
            setAlbumStates(prev => ({
                ...prev,
                [providerId]: mergeProviderAlbumPage(prev[providerId], ownerKey, page, true),
            }));
        } catch (error) {
            console.warn('[AndroidStreaming] Failed to load more provider albums', { providerId, offset }, error);
            if (generationRef.current[key] !== gen) return;
            setAlbumStates(prev => {
                const cur = prev[providerId];
                if (!cur || cur.ownerKey !== ownerKey) return prev;
                return { ...prev, [providerId]: { ...cur, isLoadingMore: false } };
            });
        } finally {
            loadingMoreAlbumsRef.current.delete(providerId);
        }
    }, [selectedProviders]);

    const loadProviderRecommendations = useCallback(async (provider: ProviderAccountSummary, force: boolean) => {
        const providerId = provider.providerId;
        const userId = provider.user?.id ?? 'anonymous';
        const ownerKey = `${providerId}:${String(userId)}:${refreshEpoch}`;
        let caps;
        try {
            caps = omni.getProviderCapabilities(providerId);
        } catch {
            return;
        }

        // Personalized recommendation sources need sign-in for daily/recommended feeds;
        // explore-native sources serve public discovery anonymously and account feeds when signed in.
        const useExplorePrimary = Boolean(caps.explore && !caps.recommendations);
        if (!force && recommendationKeys.current.get(providerId) === ownerKey) return;
        recommendationKeys.current.set(providerId, ownerKey);
        const key = `rec:${providerId}`;
        const gen = (generationRef.current[key] ?? 0) + 1;
        generationRef.current[key] = gen;
        clearProviderInFlightSections(providerId);
        if (!useExplorePrimary && !provider.user) {
            setRecStates(prev => ({
                ...prev,
                [providerId]: { status: 'idle', ownerKey, recommendedSections: [], loadingMoreSectionIds: [] },
            }));
            return;
        }

        setRecStates(prev => {
            const existing = prev[providerId];
            return {
                ...prev,
                [providerId]: {
                    status: 'loading',
                    ownerKey,
                    recommendedSections: existing?.ownerKey === ownerKey ? existing.recommendedSections : [],
                    loadingMoreSectionIds: [],
                },
            };
        });

        const providerLabel = labelForProvider(provider);
        const providerMark = markForProvider(providerId, providerLabel);

        try {
            if (useExplorePrimary) {
                const feed = await omni.getProviderExploreFeed(providerId, providerId === 'bandcamp' ? DISCOVER_START : undefined);
                if (generationRef.current[key] !== gen) return;
                const sections = buildExploreSectionBlocks({
                    providerId,
                    providerLabel,
                    providerMark,
                    sections: feed.sections,
                    fallbackTitle: t('android.streaming.discoverSectionTitle'),
                });
                setRecStates(prev => ({
                    ...prev,
                    [providerId]: {
                        status: 'ready',
                        ownerKey,
                        recommendedSections: sections,
                        loadingMoreSectionIds: [],
                    },
                }));
                return;
            }

            const feed = await omni.getProviderHomeFeed(providerId, 35);
            if (generationRef.current[key] !== gen) return;
            const cards: StreamingCardItem[] = [];
            if (feed.dailySongs.length > 0) {
                const dailyCover = getSongCoverUrl(feed.dailySongs[0]) || undefined;
                cards.push({
                    collection: {
                        id: 'daily_recommendations',
                        providerId,
                        name: t('home.dailyRecommendations'),
                        type: 'daily_recommendations',
                        ...(dailyCover ? { coverUrl: dailyCover } : {}),
                        description: t('home.dailyRecommendationsDescription'),
                        trackCount: feed.dailySongs.length,
                    },
                    providerId,
                    providerLabel,
                    providerMark,
                    subtitle: t('home.dailyRecommendationsDescription'),
                    groupTag: 'daily',
                });
            }
            for (const col of feed.recommendedCollections) {
                cards.push({
                    collection: col,
                    providerId,
                    providerLabel,
                    providerMark,
                    subtitle: col.creator?.nickname || col.description || '',
                    groupTag: inferGroupTag(col),
                });
            }
            setRecStates(prev => ({
                ...prev,
                [providerId]: {
                    status: 'ready',
                    ownerKey,
                    recommendedSections: [
                        {
                            id: `${providerId}-recommended`,
                            title: t('android.streaming.recommendedSectionTitle'),
                            items: cards,
                            songs: [],
                        },
                    ],
                    loadingMoreSectionIds: [],
                },
            }));
        } catch (error) {
            console.warn('[AndroidStreaming] Failed to load provider recommendations', { providerId }, error);
            if (generationRef.current[key] !== gen) return;
            recommendationKeys.current.delete(providerId);
            setRecStates(prev => ({
                ...prev,
                [providerId]: {
                    status: 'error',
                    ownerKey,
                    recommendedSections: [],
                    loadingMoreSectionIds: [],
                },
            }));
        }
    }, [clearProviderInFlightSections, refreshEpoch, t]);

    useEffect(() => {
        if (!enabled) return;
        if (activeSubTab === 'albums') {
            selectedProviders.forEach(provider => {
                void loadProviderAlbums(provider, false);
            });
        } else if (activeSubTab === 'recommended') {
            selectedProviders.forEach(provider => {
                void loadProviderRecommendations(provider, false);
            });
        }
    }, [activeSubTab, enabled, loadProviderAlbums, loadProviderRecommendations, selectedProviders]);

    const loadMoreExploreSection = useCallback(async (providerId: OnlineProviderId, sectionId: string, cursor: string) => {
        const provider = selectedProviders.find(row => row.providerId === providerId);
        if (!provider) return;
        const providerLabel = labelForProvider(provider);
        const providerMark = markForProvider(providerId, providerLabel);
        const normalizedSectionId = sectionId.startsWith(`rec:${providerId}:`)
            ? sectionId.slice(`rec:${providerId}:`.length)
            : sectionId;
        if (normalizedSectionId === MUSIC_FEED_SECTION) return;
        const inFlightKey = `${providerId}:${normalizedSectionId}`;
        if (inFlightSectionKeysRef.current.has(inFlightKey)) return;
        inFlightSectionKeysRef.current.add(inFlightKey);
        const key = `rec:${providerId}`;
        const generation = generationRef.current[key];
        setRecStates(prev => {
            const cur = prev[providerId];
            if (!cur) return prev;
            const nextLoadingIds = cur.loadingMoreSectionIds.includes(normalizedSectionId)
                ? cur.loadingMoreSectionIds
                : [...cur.loadingMoreSectionIds, normalizedSectionId];
            return {
                ...prev,
                [providerId]: {
                    ...cur,
                    loadingMoreSectionIds: nextLoadingIds,
                    recommendedSections: cur.recommendedSections.map(sec => (
                        sec.id === normalizedSectionId && sec.moreError
                            ? { ...sec, moreError: false }
                            : sec
                    )),
                },
            };
        });
        try {
            const page = await omni.getProviderExploreSectionItems(providerId, cursor);
            if (generationRef.current[key] !== generation) return;
            const appended = splitExploreSectionEntries(page.items, providerId, providerLabel, providerMark);
            setRecStates(prev => {
                const cur = prev[providerId];
                if (!cur) return prev;
                return {
                    ...prev,
                    [providerId]: {
                        ...cur,
                        loadingMoreSectionIds: cur.loadingMoreSectionIds.filter(id => id !== normalizedSectionId),
                        recommendedSections: cur.recommendedSections.map(sec => {
                            if (sec.id !== normalizedSectionId || sec.moreCursor !== cursor) return sec;
                            const nextCursor = resolveNextSectionCursor(cursor, page.moreCursor);
                            return {
                                ...sec,
                                items: mergeUniqueByKey(
                                    sec.items,
                                    appended.items,
                                    item => `${item.collection.type}:${String(item.collection.id)}`,
                                ),
                                songs: mergeUniqueByKey(
                                    sec.songs,
                                    appended.songs,
                                    entry => String(entry.song.id),
                                ),
                                moreCursor: nextCursor,
                                reachedEnd: !nextCursor,
                                moreError: false,
                            };
                        }),
                    },
                };
            });
        } catch (error) {
            if (generationRef.current[key] !== generation) return;
            console.warn('[AndroidStreaming] Failed to load more explore items', { providerId, sectionId }, error);
            setRecStates(prev => {
                const cur = prev[providerId];
                if (!cur) return prev;
                return {
                    ...prev,
                    [providerId]: {
                        ...cur,
                        loadingMoreSectionIds: cur.loadingMoreSectionIds.filter(id => id !== normalizedSectionId),
                        recommendedSections: cur.recommendedSections.map(sec => (
                            sec.id === normalizedSectionId
                                ? { ...sec, moreError: true }
                                : sec
                        )),
                    },
                };
            });
        } finally {
            if (generationRef.current[key] === generation) {
                inFlightSectionKeysRef.current.delete(inFlightKey);
            }
        }
    }, [selectedProviders]);

    const refresh = useCallback(() => {
        // Bumping refreshEpoch updates ownerKey and lets the activeSubTab effect trigger one clean reload.
        setRefreshEpoch(prev => prev + 1);
    }, []);

    const refreshFromStart = useCallback(() => {
        if (readingMusicFeed && musicFeed) void refreshMusicFeed();
        refresh();
    }, [musicFeed, readingMusicFeed, refresh]);

    /**
     * Re-reads one platform's recommendations / feed (or its saved albums on the albums tab) and leaves the
     * other platforms' loaded pages untouched. The caller shows a spinner on that platform's feed header.
     */
    const refreshProvider = useCallback(async (providerId: OnlineProviderId) => {
        const provider = selectedProviders.find(row => row.providerId === providerId);
        if (!provider) return;
        setRefreshingProviders(prev => ({ ...prev, [providerId]: true }));
        try {
            if (activeSubTab === 'recommended') {
                await loadProviderRecommendations(provider, true);
            } else if (activeSubTab === 'albums') {
                await loadProviderAlbums(provider, true);
            }
        } finally {
            setRefreshingProviders(prev => {
                const next = { ...prev };
                delete next[providerId];
                return next;
            });
        }
    }, [activeSubTab, loadProviderAlbums, loadProviderRecommendations, selectedProviders]);

    const playlistSections = useMemo<StreamingSectionBlock[]>(() => (
        selectedProviders
            .filter(provider => {
                try {
                    return omni.getProviderCapabilities(provider.providerId).playlists;
                } catch {
                    return false;
                }
            })
            .map(provider => {
                const providerLabel = labelForProvider(provider);
                const providerMark = markForProvider(provider.providerId, providerLabel);
                const rawCollections = resolveProviderPlaylistCollections(provider, fallbackPlaylists);
                const items: StreamingCardItem[] = rawCollections
                    .filter(item => item.type !== 'cloud' && item.type !== 'listening_rank')
                    .map(col => ({
                        collection: col,
                        providerId: provider.providerId,
                        providerLabel,
                        providerMark,
                        subtitle: col.creator?.nickname || col.description || '',
                        groupTag: inferGroupTag(col),
                    }));
                return {
                    id: `playlists:${provider.providerId}`,
                    providerId: provider.providerId,
                    providerLabel,
                    providerMark,
                    ...(provider.user?.avatarUrl ? { providerAvatarUrl: provider.user.avatarUrl } : {}),
                    title: t('android.streaming.playlistsSectionTitle'),
                    items,
                    isLoading: provider.hydration === 'loading' && items.length === 0,
                    needsSignIn: !provider.user,
                    signedIn: Boolean(provider.user),
                    error: provider.status === 'error' && items.length === 0,
                };
            })
    ), [fallbackPlaylists, selectedProviders, t]);

    const albumSections = useMemo<StreamingSectionBlock[]>(() => {
        const blocks: StreamingSectionBlock[] = [];
        for (const provider of selectedProviders) {
            const providerLabel = labelForProvider(provider);
            const providerMark = markForProvider(provider.providerId, providerLabel);
            const state = albumStates[provider.providerId];
            if (!provider.user) {
                blocks.push({
                    id: `albums:${provider.providerId}:signin`,
                    providerId: provider.providerId,
                    providerLabel,
                    providerMark,
                    title: t('android.streaming.albumsSectionTitle'),
                    items: [],
                    isLoading: false,
                    needsSignIn: true,
                    signedIn: false,
                    error: false,
                });
                continue;
            }
            const rawAlbums = state?.albums ?? [];
            const purchased = rawAlbums.filter(item => item.providerData?.collectionGroup === 'collection');
            const wishlist = rawAlbums.filter(item => item.providerData?.collectionGroup === 'wishlist');
            const other = rawAlbums.filter(
                item => item.providerData?.collectionGroup !== 'collection' && item.providerData?.collectionGroup !== 'wishlist',
            );

            const toCard = (col: ProviderCollection): StreamingCardItem => ({
                collection: col,
                providerId: provider.providerId,
                providerLabel,
                providerMark,
                subtitle: col.artists?.map(a => a.name).filter(Boolean).join(', ') || col.description || '',
                groupTag: inferGroupTag(col),
            });

            if (purchased.length > 0 || wishlist.length > 0) {
                if (purchased.length > 0) {
                    const groupTotal = readGroupTotal(purchased);
                    const totalCount = groupTotal !== undefined ? Math.max(groupTotal, purchased.length) : undefined;
                    const groupHasMore = Boolean(state?.hasMore)
                        && (totalCount !== undefined ? purchased.length < totalCount : true);
                    blocks.push({
                        id: `albums:${provider.providerId}:collection`,
                        providerId: provider.providerId,
                        providerLabel,
                        providerMark,
                        ...(provider.user?.avatarUrl ? { providerAvatarUrl: provider.user.avatarUrl } : {}),
                        title: t('android.streaming.collectionGroupTitle'),
                        items: purchased.map(toCard),
                        ...(totalCount !== undefined ? { totalCount } : {}),
                        hasMore: groupHasMore,
                        paginationKind: 'albums',
                        isLoading: state?.status === 'loading',
                        isLoadingMore: Boolean(state?.isLoadingMore),
                        needsSignIn: false,
                        signedIn: true,
                        error: state?.status === 'error',
                    });
                }
                if (wishlist.length > 0) {
                    const groupTotal = readGroupTotal(wishlist);
                    const totalCount = groupTotal !== undefined ? Math.max(groupTotal, wishlist.length) : undefined;
                    const groupHasMore = Boolean(state?.hasMore)
                        && (totalCount !== undefined ? wishlist.length < totalCount : true);
                    blocks.push({
                        id: `albums:${provider.providerId}:wishlist`,
                        providerId: provider.providerId,
                        providerLabel,
                        providerMark,
                        ...(provider.user?.avatarUrl ? { providerAvatarUrl: provider.user.avatarUrl } : {}),
                        title: t('android.streaming.wishlistGroupTitle'),
                        items: wishlist.map(toCard),
                        ...(totalCount !== undefined ? { totalCount } : {}),
                        hasMore: groupHasMore,
                        paginationKind: 'albums',
                        isLoading: state?.status === 'loading',
                        isLoadingMore: Boolean(state?.isLoadingMore),
                        needsSignIn: false,
                        signedIn: true,
                        error: state?.status === 'error',
                    });
                }
            } else {
                const totalCount = state?.total !== undefined
                    ? Math.max(state.total, other.length)
                    : (state?.status === 'ready' && !state.hasMore ? other.length : undefined);
                blocks.push({
                    id: `albums:${provider.providerId}:saved`,
                    providerId: provider.providerId,
                    providerLabel,
                    providerMark,
                    ...(provider.user?.avatarUrl ? { providerAvatarUrl: provider.user.avatarUrl } : {}),
                    title: t('android.streaming.albumsSectionTitle'),
                    items: other.map(toCard),
                    ...(totalCount !== undefined ? { totalCount } : {}),
                    hasMore: Boolean(state?.hasMore),
                    paginationKind: 'albums',
                    isLoading: state?.status === 'loading' || (!state && Boolean(provider.user)),
                    isLoadingMore: Boolean(state?.isLoadingMore),
                    needsSignIn: false,
                    signedIn: true,
                    error: state?.status === 'error',
                });
            }
        }
        return blocks;
    }, [albumStates, selectedProviders, t]);

    const recommendedSections = useMemo<StreamingSectionBlock[]>(() => {
        const blocks: StreamingSectionBlock[] = [];
        for (const provider of selectedProviders) {
            const providerLabel = labelForProvider(provider);
            const providerMark = markForProvider(provider.providerId, providerLabel);
            let caps;
            try {
                caps = omni.getProviderCapabilities(provider.providerId);
            } catch {
                continue;
            }
            const useExplorePrimary = Boolean(caps.explore && !caps.recommendations);
            const state = recStates[provider.providerId];
            if (!useExplorePrimary && !provider.user) {
                blocks.push({
                    id: `rec:${provider.providerId}:signin`,
                    providerId: provider.providerId,
                    providerLabel,
                    providerMark,
                    title: t('android.streaming.recommendedSectionTitle'),
                    items: [],
                    isLoading: false,
                    needsSignIn: true,
                    signedIn: false,
                    error: false,
                });
                continue;
            }
            if (provider.providerId === 'bandcamp' && provider.user) {
                const { items } = splitExploreSectionEntries(musicFeed?.items ?? [], provider.providerId, providerLabel, providerMark);
                const pending = !musicFeed || musicFeed.status === 'idle' || musicFeed.status === 'loading';
                const failed = musicFeed?.status === 'error' || musicFeed?.failedRead === 'latest';
                blocks.push({
                    id: `rec:${provider.providerId}:${MUSIC_FEED_SECTION}`,
                    providerId: provider.providerId,
                    providerLabel,
                    providerMark,
                    providerAvatarUrl: provider.user.avatarUrl,
                    title: t('android.streaming.musicFeedSectionTitle'),
                    items,
                    hasMore: Boolean(musicFeed?.cursor),
                    paginationKind: 'explore',
                    isLoading: pending && items.length === 0,
                    isRefreshing: Boolean(musicFeed?.isRefreshing),
                    isLoadingMore: Boolean(musicFeed?.isLoadingMore),
                    needsSignIn: false,
                    signedIn: true,
                    error: failed,
                    batchAction: failed ? 'retry' : 'latest',
                    reachedEnd: musicFeed?.reachedEnd,
                    refreshNotice: musicFeed?.refreshNotice,
                    moreError: musicFeed?.moreError,
                });
            }
            const loadedSections = state?.recommendedSections ?? [];
            if (loadedSections.length === 0) {
                const discover = provider.providerId === 'bandcamp';
                blocks.push({
                    id: `rec:${provider.providerId}:${discover ? DISCOVER_SECTION : 'pending'}`,
                    providerId: provider.providerId,
                    providerLabel,
                    providerMark,
                    ...(provider.user?.avatarUrl ? { providerAvatarUrl: provider.user.avatarUrl } : {}),
                    title: useExplorePrimary
                        ? (provider.user && !discover ? t('android.streaming.musicFeedSectionTitle') : t('android.streaming.discoverSectionTitle'))
                        : t('android.streaming.recommendedSectionTitle'),
                    items: [],
                    isLoading: state?.status === 'loading' || !state,
                    needsSignIn: false,
                    signedIn: Boolean(provider.user),
                    error: state?.status === 'error',
                });
                continue;
            }
            for (const sec of loadedSections) {
                blocks.push({
                    id: `rec:${provider.providerId}:${sec.id}`,
                    providerId: provider.providerId,
                    providerLabel,
                    providerMark,
                    ...(provider.user?.avatarUrl ? { providerAvatarUrl: provider.user.avatarUrl } : {}),
                    title: sec.title,
                    items: sec.items,
                    songs: sec.songs,
                    hasMore: Boolean(sec.moreCursor),
                    ...(sec.moreCursor || sec.reachedEnd || sec.moreError ? { paginationKind: 'explore' as const } : {}),
                    isLoading: state?.status === 'loading' && sec.items.length === 0 && sec.songs.length === 0,
                    needsSignIn: false,
                    signedIn: Boolean(provider.user),
                    error: state?.status === 'error' && sec.items.length === 0 && sec.songs.length === 0,
                    moreCursor: sec.moreCursor,
                    isLoadingMore: Boolean(state?.loadingMoreSectionIds.includes(sec.id)),
                    isRefreshing: Boolean(refreshingProviders[provider.providerId]),
                    reachedEnd: sec.reachedEnd,
                    moreError: sec.moreError,
                });
            }
        }
        return blocks;
    }, [musicFeed, recStates, refreshingProviders, selectedProviders, t]);

    const isLoadingAny = useMemo(() => {
        const activeBlocks = activeSubTab === 'playlists'
            ? playlistSections
            : activeSubTab === 'albums'
                ? albumSections
                : recommendedSections;
        return activeBlocks.some(block => block.isLoading);
    }, [activeSubTab, albumSections, playlistSections, recommendedSections]);

    return useMemo(() => ({
        selectedProviders,
        supportsPlaylists,
        playlistSections,
        albumSections,
        recommendedSections,
        isLoadingAny,
        refresh,
        refreshFromStart,
        refreshProvider,
        loadMoreProviderAlbums,
        loadMoreExploreSection,
    }), [
        albumSections,
        isLoadingAny,
        loadMoreExploreSection,
        loadMoreProviderAlbums,
        playlistSections,
        recommendedSections,
        refresh,
        refreshFromStart,
        refreshProvider,
        selectedProviders,
        supportsPlaylists,
    ]);
};
