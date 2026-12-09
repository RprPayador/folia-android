import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
    OnlineProviderId,
    ProviderAccountSummary,
    ProviderCollection,
    ProviderMark,
    ProviderPage,
} from '../../types/onlineMusic';
import { omni } from '../../services/onlineMusic/omni';
import { getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import type { AndroidStreamingSubTab } from './androidUiStore';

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

export interface StreamingSectionBlock {
    id: string;
    providerId: OnlineProviderId;
    providerLabel: string;
    providerMark: ProviderMark;
    providerAvatarUrl?: string;
    title: string;
    subtitle?: string;
    items: StreamingCardItem[];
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
        moreCursor?: string;
    }>;
    loadingMoreSectionId?: string | null;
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
        && added.length > 0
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
    const [recStates, setRecStates] = useState<Record<string, ProviderRecFeedState>>({});
    const [refreshEpoch, setRefreshEpoch] = useState(0);
    const generationRef = useRef<Record<string, number>>({});
    const albumStatesRef = useRef<Record<string, ProviderAlbumFeedState>>({});
    const loadingMoreAlbumsRef = useRef<Set<string>>(new Set());

    albumStatesRef.current = albumStates;

    const selectedProviders = useMemo(() => (
        selectedSourceIds
            .map(id => providers.find(row => row.providerId === id))
            .filter((row): row is ProviderAccountSummary => Boolean(row))
    ), [providers, selectedSourceIds]);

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
        if (!useExplorePrimary && !provider.user) {
            setRecStates(prev => ({
                ...prev,
                [providerId]: { status: 'idle', ownerKey, recommendedSections: [] },
            }));
            return;
        }

        let shouldSkip = false;
        setRecStates(prev => {
            const existing = prev[providerId];
            if (!force && existing && existing.ownerKey === ownerKey && (existing.status === 'loading' || existing.status === 'ready')) {
                shouldSkip = true;
                return prev;
            }
            return {
                ...prev,
                [providerId]: {
                    status: 'loading',
                    ownerKey,
                    recommendedSections: existing?.ownerKey === ownerKey ? existing.recommendedSections : [],
                },
            };
        });
        if (shouldSkip) return;

        const key = `rec:${providerId}`;
        const gen = (generationRef.current[key] ?? 0) + 1;
        generationRef.current[key] = gen;

        const providerLabel = labelForProvider(provider);
        const providerMark = markForProvider(providerId, providerLabel);

        try {
            if (useExplorePrimary) {
                const feed = await omni.getProviderExploreFeed(providerId);
                if (generationRef.current[key] !== gen) return;
                const sections = feed.sections.map(section => ({
                    id: section.id,
                    title: section.title || t('android.streaming.discoverSectionTitle'),
                    moreCursor: section.moreCursor,
                    items: section.items
                        .filter((entry): entry is Extract<typeof entry, { kind: 'collection' }> => entry.kind === 'collection')
                        .map(entry => ({
                            collection: entry.collection,
                            providerId,
                            providerLabel,
                            providerMark,
                            subtitle: entry.subtitle
                                || entry.collection.description
                                || entry.collection.artists?.map(a => a.name).filter(Boolean).join(', ')
                                || '',
                            groupTag: inferGroupTag(entry.collection),
                        })),
                }));
                setRecStates(prev => ({
                    ...prev,
                    [providerId]: {
                        status: 'ready',
                        ownerKey,
                        recommendedSections: sections,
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
                        },
                    ],
                },
            }));
        } catch (error) {
            console.warn('[AndroidStreaming] Failed to load provider recommendations', { providerId }, error);
            if (generationRef.current[key] !== gen) return;
            setRecStates(prev => ({
                ...prev,
                [providerId]: {
                    status: 'error',
                    ownerKey,
                    recommendedSections: [],
                },
            }));
        }
    }, [refreshEpoch, t]);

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
        setRecStates(prev => {
            const cur = prev[providerId];
            if (!cur) return prev;
            return { ...prev, [providerId]: { ...cur, loadingMoreSectionId: normalizedSectionId } };
        });
        try {
            const page = await omni.getProviderExploreSectionItems(providerId, cursor);
            const appended: StreamingCardItem[] = page.items
                .filter((entry): entry is Extract<typeof entry, { kind: 'collection' }> => entry.kind === 'collection')
                .map(entry => ({
                    collection: entry.collection,
                    providerId,
                    providerLabel,
                    providerMark,
                    subtitle: entry.subtitle
                        || entry.collection.description
                        || entry.collection.artists?.map(a => a.name).filter(Boolean).join(', ')
                        || '',
                    groupTag: inferGroupTag(entry.collection),
                }));
            setRecStates(prev => {
                const cur = prev[providerId];
                if (!cur) return prev;
                return {
                    ...prev,
                    [providerId]: {
                        ...cur,
                        loadingMoreSectionId: null,
                        recommendedSections: cur.recommendedSections.map(sec => (
                            sec.id === normalizedSectionId
                                ? {
                                    ...sec,
                                    items: [...sec.items, ...appended],
                                    moreCursor: page.moreCursor,
                                }
                                : sec
                        )),
                    },
                };
            });
        } catch (error) {
            console.warn('[AndroidStreaming] Failed to load more explore items', { providerId, sectionId }, error);
            setRecStates(prev => {
                const cur = prev[providerId];
                if (!cur) return prev;
                return { ...prev, [providerId]: { ...cur, loadingMoreSectionId: null } };
            });
        }
    }, [selectedProviders]);

    const refresh = useCallback(() => {
        // Bumping refreshEpoch updates ownerKey and lets the activeSubTab effect trigger one clean reload.
        setRefreshEpoch(prev => prev + 1);
    }, []);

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
                const totalCount = state?.total !== undefined ? Math.max(state.total, other.length) : undefined;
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
            const loadedSections = state?.recommendedSections ?? [];
            if (loadedSections.length === 0) {
                blocks.push({
                    id: `rec:${provider.providerId}:pending`,
                    providerId: provider.providerId,
                    providerLabel,
                    providerMark,
                    ...(provider.user?.avatarUrl ? { providerAvatarUrl: provider.user.avatarUrl } : {}),
                    title: useExplorePrimary
                        ? (provider.user ? t('android.streaming.musicFeedSectionTitle') : t('android.streaming.discoverSectionTitle'))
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
                    hasMore: Boolean(sec.moreCursor),
                    ...(sec.moreCursor ? { paginationKind: 'explore' as const } : {}),
                    isLoading: state?.status === 'loading' && sec.items.length === 0,
                    needsSignIn: false,
                    signedIn: Boolean(provider.user),
                    error: state?.status === 'error' && sec.items.length === 0,
                    moreCursor: sec.moreCursor,
                    isLoadingMore: state?.loadingMoreSectionId === sec.id,
                });
            }
        }
        return blocks;
    }, [recStates, selectedProviders, t]);

    const isLoadingAny = useMemo(() => {
        const activeBlocks = activeSubTab === 'playlists'
            ? playlistSections
            : activeSubTab === 'albums'
                ? albumSections
                : recommendedSections;
        return activeBlocks.some(block => block.isLoading);
    }, [activeSubTab, albumSections, playlistSections, recommendedSections]);

    return {
        selectedProviders,
        supportsPlaylists,
        playlistSections,
        albumSections,
        recommendedSections,
        isLoadingAny,
        refresh,
        loadMoreProviderAlbums,
        loadMoreExploreSection,
    };
};
