import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
    OnlineProviderId,
    ProviderAccountSummary,
    ProviderCollection,
    ProviderMark,
} from '../../types/onlineMusic';
import { omni } from '../../services/onlineMusic/omni';
import { getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import type { AndroidStreamingSubTab } from './androidUiStore';

// Multi-source data loader for the Android Streaming view: fetches playlists, saved albums/Collection/Wishlist,
// and per-source recommended / Music Feed / Discover sections concurrently without mutating activeProviderId.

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
    title: string;
    subtitle?: string;
    items: StreamingCardItem[];
    isLoading: boolean;
    needsSignIn: boolean;
    signedIn: boolean;
    error: boolean;
    moreCursor?: string;
    isLoadingMore?: boolean;
}

interface ProviderFeedState {
    status: 'idle' | 'loading' | 'ready' | 'error';
    ownerKey: string;
    albums: ProviderCollection[];
    recommendedSections: Array<{
        id: string;
        title: string;
        items: StreamingCardItem[];
        moreCursor?: string;
    }>;
    loadingMoreSectionId?: string | null;
}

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
    const [albumStates, setAlbumStates] = useState<Record<string, ProviderFeedState>>({});
    const [recStates, setRecStates] = useState<Record<string, ProviderFeedState>>({});
    const [refreshEpoch, setRefreshEpoch] = useState(0);
    const generationRef = useRef<Record<string, number>>({});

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
            setAlbumStates(prev => ({
                ...prev,
                [providerId]: { status: 'idle', ownerKey: '', albums: [], recommendedSections: [] },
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
            return {
                ...prev,
                [providerId]: {
                    status: 'loading',
                    ownerKey,
                    albums: existing?.ownerKey === ownerKey ? existing.albums : [],
                    recommendedSections: [],
                },
            };
        });
        if (shouldSkip) return;

        const key = `albums:${providerId}`;
        const gen = (generationRef.current[key] ?? 0) + 1;
        generationRef.current[key] = gen;

        try {
            const page = await omni.getProviderUserAlbums(providerId, userId, { limit: 100, offset: 0 });
            if (generationRef.current[key] !== gen) return;
            setAlbumStates(prev => ({
                ...prev,
                [providerId]: {
                    status: 'ready',
                    ownerKey,
                    albums: page.items,
                    recommendedSections: [],
                },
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
                    recommendedSections: [],
                },
            }));
        }
    }, [refreshEpoch]);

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
                [providerId]: { status: 'idle', ownerKey, albums: [], recommendedSections: [] },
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
                    albums: [],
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
                        albums: [],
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
                    albums: [],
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
                    albums: [],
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
        setRecStates(prev => {
            const cur = prev[providerId];
            if (!cur) return prev;
            return { ...prev, [providerId]: { ...cur, loadingMoreSectionId: sectionId } };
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
                            sec.id === sectionId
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
                    blocks.push({
                        id: `albums:${provider.providerId}:collection`,
                        providerId: provider.providerId,
                        providerLabel,
                        providerMark,
                        title: t('android.streaming.collectionGroupTitle'),
                        items: purchased.map(toCard),
                        isLoading: state?.status === 'loading',
                        needsSignIn: false,
                        signedIn: true,
                        error: state?.status === 'error',
                    });
                }
                if (wishlist.length > 0) {
                    blocks.push({
                        id: `albums:${provider.providerId}:wishlist`,
                        providerId: provider.providerId,
                        providerLabel,
                        providerMark,
                        title: t('android.streaming.wishlistGroupTitle'),
                        items: wishlist.map(toCard),
                        isLoading: state?.status === 'loading',
                        needsSignIn: false,
                        signedIn: true,
                        error: state?.status === 'error',
                    });
                }
            } else {
                blocks.push({
                    id: `albums:${provider.providerId}:saved`,
                    providerId: provider.providerId,
                    providerLabel,
                    providerMark,
                    title: t('android.streaming.albumsSectionTitle'),
                    items: other.map(toCard),
                    isLoading: state?.status === 'loading' || (!state && Boolean(provider.user)),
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
                    title: sec.title,
                    items: sec.items,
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
        loadMoreExploreSection,
    };
};
