import type { SongResult } from '../../../types';
import type {
    OmniCollection,
    OmniProviderCapabilities,
    OmniProviderId,
    OmniProviderSummary,
    OnlineMusicProvider,
    ProviderMark,
    ProviderNotice,
} from '../../../types/onlineMusic';
import type { OnlineProviderAccountState } from '../../../stores/useOnlineProviderAccountStore';
import { getPlaybackSourceRef } from '../../../utils/appPlaybackGuards';
import {
    getOnlineMusicProvider,
    getOnlineMusicProviderRegistryVersion,
    listOnlineMusicProviders,
    providerSupports,
    requireOnlineMusicProvider,
    sortOnlineMusicSourceIds,
    subscribeOnlineMusicProviderRegistry,
} from '../providerRegistry';
import { getSourceStates, getSourceStatesVersion } from '../sourceStates';
import { itemTraits } from '../itemTraits';
import {
    activeProviderId,
    getProviderAccount,
    isReadOnlyListType,
    isSourceShown,
    listMatchingProviders,
    listShownProviders,
    subscribeProviderLists,
} from './context';

// src/services/onlineMusic/omni/providers.ts
// Provider registry queries, summaries, active provider routing, capability guards, and mutation guards.

type HeldAccount = OnlineProviderAccountState | undefined;

/** How a source used only for matching is summed up: nobody signed in, nothing being read. */
const SIGNED_OUT: OnlineProviderAccountState = Object.freeze({
    status: 'anonymous',
    user: null,
    collections: [],
    likedSongIds: [],
    wantedLikes: {},
    hydration: 'ready',
    freshness: 'fresh',
});

/** One source's summary: what it is, and its account as held. */
const summaryOf = (provider: OnlineMusicProvider, account: HeldAccount): OmniProviderSummary => ({
    providerId: provider.id,
    displayName: provider.displayName,
    shortName: provider.shortName || provider.displayName,
    shortNameKey: provider.shortNameKey,
    availability: provider.getAvailability?.() ?? { configured: true },
    requiresAccount: provider.capabilities.auth,
    status: account?.status || 'unknown',
    user: account?.user || null,
    collections: account?.collections || [],
    error: account?.error,
    hydration: account?.hydration || 'loading',
    freshness: account?.freshness || 'stale',
    lastUpdatedAt: account?.lastUpdatedAt,
});

/** What a platform that is not there supports: nothing (no platform at all is an empty state, not an error). */
const NO_CAPABILITIES: OmniProviderCapabilities = Object.freeze({
    search: false,
    playback: false,
    lyrics: false,
    auth: false,
    userLibrary: false,
    playlists: false,
    albums: false,
    artists: false,
    recommendations: false,
    mutations: false,
    wordByWordLyrics: false,
});

// The provider lists change at runtime: Folium mods register and remove sources, and a source is switched
// between enabled, used only for matching and off (plan §5.3). A useSyncExternalStore pair for the UI: both
// follow the registry and the source states.
export const subscribeProviders = (listener: () => void): (() => void) => subscribeProviderLists(listener);

export const getProviderRegistryVersion = (): number => getOnlineMusicProviderRegistryVersion() + getSourceStatesVersion();

// The sources the interface shows (isSourceShown above): the enabled ones. Everything drawn for the
// listener, and everything a mod is shown, lists these.
export const getProviderSummaries = (): OmniProviderSummary[] => (
    listShownProviders().map(provider => summaryOf(provider, getProviderAccount(provider.id)))
);

// The sources that may be asked to match (the lyric and the metadata match, plan §7.1): the shown ones, and
// the ones used only for matching, which are summed up signed out (plan §5.3).
export const getMatchingProviderSummaries = (): OmniProviderSummary[] => (
    listMatchingProviders().map(provider => summaryOf(provider, isSourceShown(provider.id) ? getProviderAccount(provider.id) : SIGNED_OUT))
);

// The sources the interface does not show now (plan §5.3): registered and used only for matching or switched
// off, and the ones the source states name as not enabled (a source mod switched off is not registered). Their
// songs stay where they are (the play history, the queue), marked.
export const getSourcesNotShown = (): OmniProviderId[] => {
    const ids = new Set(listOnlineMusicProviders().map(provider => provider.id).filter(id => !isSourceShown(id)));
    Object.entries(getSourceStates()).forEach(([id, state]) => {
        if (state !== 'enabled') ids.add(id);
    });
    return [...ids];
};

// Whether the interface shows `providerId` now: registered and enabled.
export const isProviderShown = (providerId: OmniProviderId): boolean => (
    Boolean(getOnlineMusicProvider(providerId)) && isSourceShown(providerId)
);

// Whether `providerId` is switched on in the source states (registered yet or not). A song of a source that
// is switched to "used only for matching" or off does not play, not even from a kept copy.
export const isSourceSwitchedOn = (providerId: OmniProviderId): boolean => isSourceShown(providerId);

export const getActiveProviderSummary = (): OmniProviderSummary | undefined => {
    const providerId = activeProviderId();
    return getProviderSummaries().find(provider => provider.providerId === providerId);
};

export const getActiveCapabilities = (): OmniProviderCapabilities => (
    getOnlineMusicProvider(activeProviderId())?.capabilities ?? NO_CAPABILITIES
);

export const getProviderCapabilities = (providerId: OmniProviderId): OmniProviderCapabilities => (
    requireOnlineMusicProvider(providerId).capabilities
);

export const supportsDailySongs = (providerId: OmniProviderId): boolean => (
    typeof requireOnlineMusicProvider(providerId).recommendations?.getDailySongs === 'function'
);

// The names of a registered source whatever its state, for "Settings → Sources", which lists the sources not
// shown too; null for one not registered now (a source mod switched off).
export const getProviderNaming = (providerId: OmniProviderId): { displayName: string; shortName: string; shortNameKey?: string } | null => {
    const provider = getOnlineMusicProvider(providerId);
    return provider ? { displayName: provider.displayName, shortName: provider.shortName ?? '', shortNameKey: provider.shortNameKey } : null;
};

// Source ids in the order every list of sources follows (providerRegistry.ts); ids not registered now go last.
export const sortSourceIds = (ids: readonly OmniProviderId[]): OmniProviderId[] => sortOnlineMusicSourceIds(ids);

export const getProviderLabel = (providerId: OmniProviderId): string => {
    const provider = getOnlineMusicProvider(providerId);
    return provider?.shortName || provider?.displayName || providerId;
};

// 平台的记号（一个字和一种颜色）。平台没有声明就回 null，界面自己从它的短名取。
export const getProviderMark = (providerId: OmniProviderId): ProviderMark | null => (
    getOnlineMusicProvider(providerId)?.mark ?? null
);

// Starts what each provider watches while the app is open (`watch`): the registered ones,
// once. Answers with the way to stop them all.
// A provider registered later (a Folium source mod) is watched from then on, and one taken out is stopped.
export const watchProviders = (tell: (notice: ProviderNotice) => void): (() => void) => {
    const watched = new Map<OnlineMusicProvider, () => void>();
    const settle = () => {
        const present = new Set(listOnlineMusicProviders());
        watched.forEach((stop, provider) => {
            if (present.has(provider)) return;
            watched.delete(provider);
            stop();
        });
        present.forEach(provider => {
            if (provider.watch && !watched.has(provider)) watched.set(provider, provider.watch(tell));
        });
    };
    settle();
    const off = subscribeOnlineMusicProviderRegistry(settle);
    return () => {
        off();
        watched.forEach(stop => stop());
        watched.clear();
    };
};

// Returns the cached playlists owned by the provider that owns the current song.
// None for a song of a source that is not shown: its kept account is not offered (plan §5.3).
export const getPlaylistsForSong = (song: SongResult): OmniCollection[] => {
    const source = getPlaybackSourceRef(song);
    if (source.kind !== 'online' || !isSourceShown(source.providerId)) return [];
    const provider = getOnlineMusicProvider(source.providerId);
    if (
        !providerSupports(provider, 'mutations')
        || !providerSupports(provider, 'playlistTrackMutations')
        || typeof provider?.mutations?.updatePlaylistTracks !== 'function'
    ) {
        return [];
    }
    const collections = getProviderAccount(source.providerId)?.collections ?? [];
    return collections.filter(collection => (
        collection.type === 'playlist'
        && (provider.mutations?.canAddToPlaylist?.(collection) ?? true)
    ));
};

// Not for a song of a source that is not shown: nothing is written to its kept account (plan §5.3).
export const canAddSongToPlaylist = (song: SongResult): boolean => {
    const source = getPlaybackSourceRef(song);
    if (source.kind !== 'online' || !isSourceShown(source.providerId)) return false;
    const provider = getOnlineMusicProvider(source.providerId);
    return providerSupports(provider, 'mutations')
        && providerSupports(provider, 'playlistTrackMutations')
        && typeof provider?.mutations?.updatePlaylistTracks === 'function';
};

// Whether a playlist can be made on the song's provider to put the song in.
export const canCreatePlaylistForSong = (song: SongResult): boolean => {
    const source = getPlaybackSourceRef(song);
    return source.kind === 'online'
        && canAddSongToPlaylist(song)
        && typeof getOnlineMusicProvider(source.providerId)?.mutations?.createPlaylist === 'function';
};

// Whether the source keeps likes in an account at all (its declared capabilities, whatever the song and whether
// the source is shown). A source without it has no heart of its own: the app keeps those hearts itself, in
// Folia's "Liked songs" (utils/foliaHeart). A source that is not registered has none either.
export const sourceHasLikes = (providerId: OmniProviderId): boolean => {
    const provider = getOnlineMusicProvider(providerId);
    return providerSupports(provider, 'mutations')
        && providerSupports(provider, 'likes')
        && typeof provider?.mutations?.likeSong === 'function';
};

// Not for a song of a source that is not shown: nothing is written to its kept account (plan §5.3).
export const canLikeSong = (song: SongResult): boolean => {
    const source = getPlaybackSourceRef(song);
    if (source.kind !== 'online' || !isSourceShown(source.providerId)) return false;
    return sourceHasLikes(source.providerId)
        // An item of a kind its source says cannot be liked (plan §4.4).
        && itemTraits(song).likable;
};

export const canEditCollectionTracks = (collection: OmniCollection): boolean => {
    const provider = getOnlineMusicProvider(collection.providerId);
    // The listening ranking is the platform's count of plays: nobody edits it; nor an artist's songs.
    if (isReadOnlyListType(collection.type) || !providerSupports(provider, 'mutations')) return false;
    if (collection.isLiked === true) {
        return providerSupports(provider, 'likes') && typeof provider?.mutations?.likeSong === 'function';
    }
    return providerSupports(provider, 'playlistTrackMutations')
        && typeof provider?.mutations?.updatePlaylistTracks === 'function'
        && (provider.mutations.canEditPlaylistTracks?.(collection) ?? true);
};

// Not for a song of a source that is not shown: nothing is written to its kept account (plan §5.3).
export const canDislikeSong = (song: SongResult): boolean => {
    const source = getPlaybackSourceRef(song);
    if (source.kind !== 'online' || !isSourceShown(source.providerId)) return false;
    const provider = getOnlineMusicProvider(source.providerId);
    return providerSupports(provider, 'recommendations')
        && typeof provider?.recommendations?.dislikeSong === 'function';
};

/** 每日推荐里「不喜欢并换一首」：集合所属 provider 有 dislikeSong 才能管理推荐（有日推不等于能不喜欢）。 */
export const canDislikeCollectionSongs = (collection: OmniCollection): boolean => {
    const provider = getOnlineMusicProvider(collection.providerId);
    return providerSupports(provider, 'recommendations')
        && typeof provider?.recommendations?.dislikeSong === 'function';
};

export const canSubscribeCollection = (collection: OmniCollection): boolean => {
    const provider = getOnlineMusicProvider(collection.providerId);
    if (
        isReadOnlyListType(collection.type)
        || !providerSupports(provider, 'mutations')
        || !providerSupports(provider, 'playlistSubscription')
        || provider?.mutations?.canSubscribe?.(collection) === false
    ) {
        return false;
    }
    if (collection.type === 'album') return typeof provider?.mutations?.subscribeAlbum === 'function';
    // 自己的歌单（含「我喜欢」）谈不上收藏。以前靠「能编辑就不显示收藏」挡住，但有的平台能收藏歌单却不能红心，
    // 「我喜欢」编辑不了，会落到收藏分支，一点就是去收藏自己的 201 目录。
    if (collection.isOwned === true || collection.isLiked === true) return false;
    return typeof provider?.mutations?.subscribePlaylist === 'function';
};
