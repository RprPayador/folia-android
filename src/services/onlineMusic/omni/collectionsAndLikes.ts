import type { SongResult, UnifiedSong } from '../../../types';
import type {
    JsonValue,
    MediaId,
    OmniCollection,
    OmniPage,
    OmniProviderId,
    OmniUser,
    OnlineMusicProvider,
    ProviderCatalogEntityKind,
    ProviderLikedSongIds,
    ProviderRawEndpoint,
    ProviderSongCatalogRefs,
} from '../../../types/onlineMusic';
import { OnlineProviderError } from '../../../types/onlineMusic';
import { useOnlineProviderAccountStore } from '../../../stores/useOnlineProviderAccountStore';
import { getPlaybackSourceRef } from '../../../utils/appPlaybackGuards';
import {
    getOnlineMusicProvider,
    providerSupports,
    requireOnlineMusicProvider,
} from '../providerRegistry';
import { saveProviderAccountSnapshot } from '../providerAccountCache';
import { createLikePresses } from '../../../utils/likePresses';
import type { LikePress, LikePresses } from '../../../utils/likePresses';
import { keptAfterRead } from '../account/keptAfterRead';
import type { AccountRead } from '../account/keptAfterRead';
import { createLikedChecks } from '../account/likedChecks';
import type { SongInPlay } from '../account/likedChecks';
import { createAccountMoments } from '../account/readMoments';
import type { AccountMoment } from '../account/readMoments';
import { createAccountReads } from '../account/accountRead';
import type { AccountReadOutcome } from '../account/accountRead';
import { withoutCredentials } from '../rawResponse';
import { resolveSongCatalogRefSet } from '../catalogRefs';
import { ARTIST_SONGS_CAP, readAlignedPages } from '../alignedPages';
import {
    activeProviderId,
    emptyPage,
    getProviderAccount,
    isReadOnlyListType,
    isSourceShown,
    likeSourceOf,
    providerForCollection,
    providerForSong,
    runRequest,
    unsupported,
    withActiveProvider,
    type PageInput,
} from './context';
import {
    canAddSongToPlaylist,
    canCreatePlaylistForSong,
    canLikeSong,
    canSubscribeCollection,
} from './providers';

// src/services/onlineMusic/omni/collectionsAndLikes.ts
// Collections/playlists reads and mutations, catalog ref resolution, like state machine, account read coordinators, and raw endpoints.

/** How many songs one playlist-add request carries (omni.addSongsToPlaylist). */
export const PLAYLIST_ADD_BATCH = 50;

/** A read of an account's liked songs under way: the account's read, a moment's, or the liked list's own (`beginLikedListRead`). */
export interface LikedListRead extends AccountRead {
    providerId: OmniProviderId;
}

export interface CollectionFacadeHooks {
    canAddSongToPlaylist: (song: SongResult) => boolean;
    updateCollectionTracks: (collection: OmniCollection, operation: 'add' | 'del', tracks: SongResult[]) => Promise<void>;
    refreshProviderPlaylists: (providerId: OmniProviderId) => Promise<OmniCollection[]>;
    getProviderLikedSongIds: (providerId: OmniProviderId, userId: MediaId) => Promise<ProviderLikedSongIds>;
}

let facadeHooks: CollectionFacadeHooks | null = null;

export const bindCollectionFacadeHooks = (hooks: CollectionFacadeHooks): void => {
    facadeHooks = hooks;
};

// 点赞状态改完要落盘：只更内存的话，重启后靠快照 hydration 的那一帧会恢复旧心形，
// 后台刷新再失败就一直是旧的。
const persistProviderLikedSongIds = async (providerId: OmniProviderId): Promise<void> => {
    const account = getProviderAccount(providerId);
    if (!account?.user) return;
    try {
        await saveProviderAccountSnapshot(providerId, {
            user: account.user,
            collections: account.collections,
            likedSongIds: account.likedSongIds,
        });
    } catch (error) {
        // 落盘失败不能把一次成功的 mutation 变成失败，下一次刷新会补上。
        console.warn('[Omni] Failed to persist liked songs after a like mutation', { providerId }, error);
    }
};

// The presses on hearts (likePresses.ts), one provider's songs apart from another's. What is
// wanted for a song whose request is not settled goes into the account store (`wantedLikes`),
// where `isSongLiked` reads it and the screen follows it.
const likePressesByProvider = new Map<OmniProviderId, LikePresses>();

const likePressesOf = (providerId: OmniProviderId): LikePresses => {
    let presses = likePressesByProvider.get(providerId);
    if (!presses) {
        presses = createLikePresses({
            name: providerId,
            onChange: wantedLikes => useOnlineProviderAccountStore.getState().updateAccount(providerId, { wantedLikes }),
        });
        likePressesByProvider.set(providerId, presses);
    }
    return presses;
};

// One like request to the song's provider. Taken, the account's liked ids follow it; refused,
// they stay as they are and the error goes up. `signal`: see `LikeSend` in likePresses.ts.
const sendSongLike = async (
    provider: OnlineMusicProvider,
    song: SongResult,
    source: { providerId: OmniProviderId; mediaId: MediaId },
    liked: boolean,
    signal: AbortSignal,
): Promise<void> => {
    if (!provider.mutations?.likeSong) return unsupported(provider.id, 'likes');

    const songKey = String(source.mediaId);
    const account = getProviderAccount(source.providerId);
    // Whether the account is still the one the request is made for: an answer that comes after
    // it was cleared or changed writes nothing into the account that is there then. A request
    // sent before the account was named (app start: the session is there, its user is read a
    // moment later) belongs to whoever is named when it is answered.
    const sentAs = account?.user?.id;
    const isSameAccount = (): boolean => (
        sentAs === undefined
        || String(getProviderAccount(source.providerId)?.user?.id) === String(sentAs)
    );

    // 失败时点赞状态保持原样，错误往上抛给调用方。
    await provider.mutations.likeSong(song, liked);

    // An answer to a request that was given up (the heart was put back and the run ended as
    // failed) writes no like: the next whole read of the liked songs says what the provider
    // holds.
    if (signal.aborted) {
        console.log(`[Like] ${source.providerId}:${songKey} answered after the request was given up; nothing is written`);
        return;
    }
    // An answer for an account that was signed out or changed meanwhile writes nothing into the
    // account that is there now. The run still ends as taken: the provider did take it.
    if (!isSameAccount()) {
        console.log(`[Like] ${source.providerId}:${songKey} answered after its account left; nothing is written`);
        return;
    }

    // 成功之后写 likedSongIds：直接调 likeSong 的入口（例如"我喜欢"网格里删歌）也必须让账号缓存
    // 跟着走，否则和 toggleSongLike 两个入口语义不同。
    //
    // @note 网易云不再是例外（2026-10-09）：它的点赞集合原来由 useNeteaseLibrary 的本地 state 当家，
    // 再单向镜像到这个 store，所以从 GridView 直接调用这里时网易云的播放器心形不会跟着变。现在那份
    // state 已经挪进这个 store，useNeteaseLibrary 不再交出点赞的集合，播放器的心形直接读这个 store
    // （usePlayerPanelModel），这里写完心形就跟着变。
    const latest = getProviderAccount(source.providerId);
    const likedSongIds = (latest?.likedSongIds ?? []).filter(id => String(id) !== songKey);
    useOnlineProviderAccountStore.getState().updateAccount(source.providerId, {
        likedSongIds: liked ? [...likedSongIds, source.mediaId] : likedSongIds,
    });
    await persistProviderLikedSongIds(source.providerId);
};

// How many reads of each provider's liked songs have begun, and the number of the newest whole
// one that was applied: an answer that comes after the whole answer of a read begun later is
// dropped. A read that was not whole only added, so it holds no other read back.
const likedReadsBegun = new Map<OmniProviderId, number>();
const likedReadsApplied = new Map<OmniProviderId, number>();

const beginLikedRead = (providerId: OmniProviderId, userId: MediaId): LikedListRead => {
    const order = (likedReadsBegun.get(providerId) ?? 0) + 1;
    likedReadsBegun.set(providerId, order);
    return { providerId, userId, beganAt: Date.now(), order };
};

// The end of a read of an account's liked songs: what was read meets what the listener pressed by
// the one rule (account/keptAfterRead.ts), and the account store is written where that changes
// what is held. Says whether it was applied, whether the liked ids changed (saving the snapshot is
// the caller's), and whether the account now holds what the answer held: it was applied and no
// song kept what Folia held because it was pressed. `notLiked`: the answer is a check of some
// songs (account/likedChecks.ts), and these it found not liked.
const applyLikedRead = (
    read: LikedListRead,
    answer: ProviderLikedSongIds,
    notLiked?: MediaId[],
): { applied: boolean; changed: boolean; alike: boolean } => {
    const account = getProviderAccount(read.providerId);
    const held = account?.likedSongIds ?? [];
    const what = notLiked
        ? `hearts of ${answer.ids.length + notLiked.length} songs in play checked (${answer.ids.length} liked)`
        : `liked songs read (${answer.whole ? 'whole' : 'not whole'}, ${answer.ids.length} ids)`;
    const presses = likePressesOf(read.providerId);
    const kept = keptAfterRead({
        read,
        answer,
        notKept: notLiked,
        held,
        signedInUserId: account?.user?.id,
        newestApplied: likedReadsApplied.get(read.providerId) ?? 0,
        touchedSince: (songKey, since) => presses.touchedSince(songKey, since),
    });
    if ('refused' in kept) {
        console.log(`[Like] ${read.providerId}: ${what} not applied: ${kept.refused}; the liked songs stay as they were`);
        return { applied: false, changed: false, alike: false };
    }
    if (answer.whole) likedReadsApplied.set(read.providerId, read.order);
    console.log(`[Like] ${read.providerId}: ${what} applied: ${kept.added} added, ${kept.removed} removed, ${kept.pressed.size} kept because pressed`);

    const changed = kept.added > 0 || kept.removed > 0;
    const alike = kept.pressed.size === 0;
    if (changed) useOnlineProviderAccountStore.getState().updateAccount(read.providerId, { likedSongIds: kept.ids });
    return { applied: true, changed, alike };
};

// Where a platform's liked list was not read to the end, the hearts of the songs in play are
// asked of it (account/likedChecks.ts), and settled by the one rule above.
const likedChecks = createLikedChecks({
    signedIn: providerId => getProviderAccount(providerId)?.user?.id ?? null,
    asker: providerId => {
        const library = getOnlineMusicProvider(providerId)?.library;
        if (typeof library?.areSongsLiked !== 'function') return null;
        const areSongsLiked = library.areSongsLiked.bind(library);
        return ids => areSongsLiked(ids);
    },
    beginLikedRead,
    applyLikedCheck: (read, liked, notLiked) => {
        if (applyLikedRead(read, { ids: liked, whole: false }, notLiked).changed) void persistProviderLikedSongIds(read.providerId);
    },
});

// A read of the liked ids, by the adapter (`getLikedSongIds`) or of the liked list from its first
// page (`endLikedListRead`), settled by the one rule; whether it was whole decides whether the
// songs in play are checked (account/likedChecks.ts).
const applyLikedIdsRead = (read: LikedListRead, answer: ProviderLikedSongIds): { changed: boolean; alike: boolean } => {
    const ended = applyLikedRead(read, answer);
    if (ended.applied) likedChecks.likedRead(read.providerId, read.userId, answer.whole);
    return ended;
};

export const getProviderLikedSongIds = async (providerId: OmniProviderId, userId: MediaId): Promise<ProviderLikedSongIds> => (
    requireOnlineMusicProvider(providerId).library?.getLikedSongIds?.(userId) ?? { ids: [], whole: false }
);

// Reads an account's liked song ids whole from its provider. What was read meets what the
// listener pressed meanwhile, and a newer account, by the one rule, and the snapshot is saved
// where the liked ids changed. Rejects where the read failed: no liked id is changed then.
// Answers whether the account now holds what the answer held (see `applyLikedRead`).
// `countedEmpty`: the platform's count of the list, asked just before, was 0 (account/readMoments.ts).
const readLikedSongIds = async (providerId: OmniProviderId, userId: MediaId, countedEmpty = false): Promise<boolean> => {
    const read = { ...beginLikedRead(providerId, userId), countedEmpty };
    const answer = await (facadeHooks ? facadeHooks.getProviderLikedSongIds(providerId, userId) : getProviderLikedSongIds(providerId, userId));
    const { changed, alike } = applyLikedIdsRead(read, answer);
    if (changed) await persistProviderLikedSongIds(providerId);
    return alike;
};

// The reads of an account from its platform (account/accountRead.ts): who is signed in, their
// playlists, their liked ids. The liked ids it reads are settled by the one rule above.
export const accountReads = createAccountReads({
    beginLikedRead,
    applyLikedRead: applyLikedIdsRead,
    forgetLikePresses: providerId => likePressesByProvider.get(providerId)?.forget(),
    // Only spans of time are measured: a clock that is set back must not hold the reads off.
    now: () => performance.now(),
});

// The moments at which an account's liked songs may have been changed in its platform's own app
// (account/readMoments.ts decides what is asked and read then). The seam to the platforms is the
// two entries below, the same for every platform: the adapter's own count of its liked list, and
// the read of the liked ids. A moment that falls into a read of the account under way joins its
// liked part and reads no second time.
const accountMoments = createAccountMoments({
    account: providerId => {
        const account = getProviderAccount(providerId);
        const userId = account?.user?.id;
        if (!account || userId === undefined) return null;
        return { userId, likedHeld: account.likedSongIds.length };
    },
    likedCount: (providerId, userId) => getOnlineMusicProvider(providerId)?.library?.getLikedSongCount?.(userId),
    readLikedWhole: (providerId, userId, countedEmpty) => accountReads.likedOfReadUnderWay(providerId) ?? readLikedSongIds(providerId, userId, countedEmpty),
    // Only spans of time are measured: a clock that is set back must not hold the checks off.
    now: () => performance.now(),
});

// Reads cached like state through Omni. A heart pressed and not yet settled answers with what
// was asked for (`pressSongLike`).
// A song of a source that is not shown shows no heart of the account it kept (plan §5.3).
export const isSongLiked = (song: SongResult): boolean => {
    const source = likeSourceOf(song);
    if (source.kind !== 'online' || !isSourceShown(source.providerId)) return false;

    const account = getProviderAccount(source.providerId);
    const songKey = String(source.mediaId);
    if (account && Object.hasOwn(account.wantedLikes, songKey)) {
        return account.wantedLikes[songKey];
    }

    for (const id of account?.likedSongIds ?? []) {
        if (String(id) === songKey) return true;
    }
    return false;
};

// A press on a song's heart: the other state than the one shown, or `liked` where it is given.
// The heart answers at once - until the request is settled, `isSongLiked` says what was asked
// for - and the request goes out after, one at a time for a song (likePresses.ts). `settled`
// tells how it ended and never rejects; after a failed request the heart shows what the
// account holds again. Throws at once where the song's provider takes no likes.
export const pressSongLike = (song: SongResult, liked?: boolean): LikePress => {
    const provider = providerForSong(song);
    if (!canLikeSong(song) || !provider.mutations?.likeSong) return unsupported(provider.id, 'likes');

    // canLikeSong 已经保证了这一点，这里只是把类型收窄；真走到就说明上面的判断被绕过了。
    const source = likeSourceOf(song);
    if (source.kind !== 'online') return unsupported(provider.id, 'likes');

    const press = likePressesOf(source.providerId).press(
        String(source.mediaId),
        liked ?? !isSongLiked(song),
        (sent, signal) => sendSongLike(provider, song, source, sent, signal),
    );
    if (!press.joined) {
        void press.settled.then(outcome => {
            if (outcome.ok) return;
            console.warn(`[Like] ${source.providerId}:${String(source.mediaId)} put back: it shows ${isSongLiked(song) ? 'liked' : 'not liked'} again, which is what the account holds`);
        });
    }
    return press;
};

// The same press, waited for: resolves once the provider holds `liked`. Rejects when a
// request failed, and when a heart pressed again meanwhile left the provider with the other
// state: the caller did not get what it asked for (the liked list's grid keeps the row then).
export const likeSong = async (song: SongResult, liked: boolean): Promise<void> => {
    const outcome = await pressSongLike(song, liked).settled;
    if (!outcome.ok) throw outcome.error;
    if (outcome.liked !== liked) {
        throw new Error(`The song ended ${outcome.liked ? 'liked' : 'not liked'}: its heart was pressed again meanwhile`);
    }
};

// Toggles a song through its source provider. `likeSong` is what keeps the account cache in
// sync, so every entry point - this one, the liked grid, a command - lands in the same state.
export const toggleSongLike = async (song: SongResult): Promise<boolean> => {
    const nextLiked = !isSongLiked(song);
    await likeSong(song, nextLiked);
    return nextLiked;
};

export const getUserPlaylists = async (userId: MediaId, page: PageInput): Promise<OmniPage<OmniCollection>> => (
    withActiveProvider(async provider => provider.library?.getUserPlaylists(userId, page.limit, page.offset) ?? emptyPage(page.offset))
);

export const getUserAlbums = async (userId: MediaId, page: PageInput): Promise<OmniPage<OmniCollection>> => (
    withActiveProvider(async provider => provider.library?.getUserAlbums?.(userId, page.limit, page.offset) ?? emptyPage(page.offset))
);

export const getProviderUserAlbums = async (
    providerId: OmniProviderId,
    userId: MediaId,
    page: PageInput,
): Promise<OmniPage<OmniCollection>> => {
    const provider = getOnlineMusicProvider(providerId);
    if (!provider || !isSourceShown(provider.id)) return emptyPage(page.offset);
    return provider.library?.getUserAlbums?.(userId, page.limit, page.offset) ?? emptyPage(page.offset);
};

// A provider without this read answers with nothing read, and not whole: nothing held is taken away.
export const getLikedSongIds = async (userId: MediaId): Promise<ProviderLikedSongIds> => (
    withActiveProvider(async provider => provider.library?.getLikedSongIds?.(userId) ?? { ids: [], whole: false })
);

export const getCloudCollection = async (user?: OmniUser): Promise<OmniCollection | null> => (
    withActiveProvider(async provider => provider.library?.getCloudCollection?.(user) ?? null)
);

export const getCollectionTracks = async (collection: OmniCollection, page: PageInput): Promise<OmniPage<UnifiedSong>> => {
    const provider = providerForCollection(collection);
    return runRequest(provider, 'collection', async () => {
        if (collection.type === 'album') {
            return await (provider.catalog?.getAlbumTracks?.(collection.id, page.limit, page.offset, collection) ?? emptyPage(page.offset));
        }
        if (collection.type === 'cloud') {
            return await (provider.catalog?.getCloudTracks?.(page.limit, page.offset, collection) ?? emptyPage(page.offset));
        }
        if (collection.type === 'listening_rank') {
            // An entry that names no span is not one this build made: there is nothing to read for it.
            if (!collection.listeningRank) return emptyPage(page.offset);
            return await (provider.catalog?.getListeningRankTracks?.(collection.listeningRank, page.limit, page.offset, collection) ?? emptyPage(page.offset));
        }
        if (collection.type === 'artist_songs') {
            // The artist page's "all songs": the id is the artist's. Read in small pages on whole
            // multiples of their size, so a provider that pages by number reads each stretch once.
            // Stops at ARTIST_SONGS_CAP songs: an artist of tens of thousands is read that far and no further.
            const getArtistSongs = provider.catalog?.getArtistSongs?.bind(provider.catalog);
            if (!getArtistSongs || page.offset >= ARTIST_SONGS_CAP) return emptyPage(page.offset);
            const read = await readAlignedPages((limit, offset) => getArtistSongs(collection.id, limit, offset), {
                limit: Math.min(page.limit, ARTIST_SONGS_CAP - page.offset),
                offset: page.offset,
            });
            return {
                ...read,
                ...(read.total !== undefined ? { total: Math.min(read.total, ARTIST_SONGS_CAP) } : {}),
                hasMore: read.hasMore && read.nextOffset < ARTIST_SONGS_CAP,
            };
        }
        return await (provider.catalog?.getPlaylistTracks?.(collection.id, page.limit, page.offset, collection) ?? emptyPage(page.offset));
    });
};

export const getAlbumDetail = async (collection: OmniCollection): Promise<OmniCollection | null> => (
    providerForCollection(collection).catalog?.getAlbumDetail?.(collection.id, collection) ?? null
);

export const getCollectionDetail = async (collection: OmniCollection): Promise<OmniCollection | null> => {
    const catalog = providerForCollection(collection).catalog;
    if (collection.type === 'album') return catalog?.getAlbumDetail?.(collection.id, collection) ?? collection;
    if (collection.type === 'playlist') return catalog?.getPlaylistDetail?.(collection.id, collection) ?? collection;
    return collection;
};

export const getArtistDetail = async (collection: OmniCollection): Promise<OmniCollection | null> => (
    providerForCollection(collection).catalog?.getArtistDetail?.(collection.id) ?? null
);

export const getArtistSongs = async (collection: OmniCollection, page: PageInput): Promise<OmniPage<UnifiedSong>> => (
    providerForCollection(collection).catalog?.getArtistSongs?.(collection.id, page.limit, page.offset) ?? emptyPage(page.offset)
);

export const getArtistAlbums = async (collection: OmniCollection, page: PageInput): Promise<OmniPage<OmniCollection>> => (
    providerForCollection(collection).catalog?.getArtistAlbums?.(collection.id, page.limit, page.offset) ?? emptyPage(page.offset)
);

export const getSubscriptionStatus = async (collection: OmniCollection): Promise<boolean> => {
    if (isReadOnlyListType(collection.type)) return false;
    const type = collection.type === 'album' ? 'album' : 'playlist';
    return providerForCollection(collection).catalog?.getSubscriptionStatus?.(type, collection.id, collection) ?? false;
};

export const subscribe = async (collection: OmniCollection, subscribed: boolean): Promise<void> => {
    const mutations = providerForCollection(collection).mutations;
    if (!canSubscribeCollection(collection)) {
        return unsupported(collection.providerId, 'collection-subscription');
    }
    if (collection.type === 'album') {
        if (!mutations?.subscribeAlbum) return unsupported(collection.providerId, 'album-subscription');
        return mutations.subscribeAlbum(collection.id, subscribed);
    }
    if (!mutations?.subscribePlaylist) return unsupported(collection.providerId, 'playlist-subscription');
    return mutations.subscribePlaylist(collection, subscribed);
};

export const updateCollectionTracks = async (
    collection: OmniCollection,
    operation: 'add' | 'del',
    tracks: SongResult[],
): Promise<void> => {
    const provider = providerForCollection(collection);
    const mutations = provider.mutations;
    if (
        isReadOnlyListType(collection.type)
        || !providerSupports(provider, 'mutations')
        || !providerSupports(provider, 'playlistTrackMutations')
        || !mutations?.updatePlaylistTracks
    ) {
        return unsupported(collection.providerId, 'playlist-track-mutations');
    }
    return mutations.updatePlaylistTracks(operation, collection, tracks);
};

// Several songs into one playlist. Every song must be of the playlist's provider: one that is not
// refuses the whole call before anything is sent. Sent PLAYLIST_ADD_BATCH at a time, in order: some
// platforms take at most 100 a request and some put the list in the query string. A batch that
// fails stops the rest, and the ones before it stay added.
export const addSongsToPlaylist = async (songs: SongResult[], playlist: OmniCollection): Promise<void> => {
    if (songs.length === 0) return;
    for (const song of songs) {
        const source = getPlaybackSourceRef(song);
        if (source.kind !== 'online') {
            throw new OnlineProviderError('unsupported', 'Only online songs can be added to online playlists');
        }
        if (playlist.providerId !== source.providerId || playlist.type !== 'playlist') {
            throw new OnlineProviderError('unsupported', 'Playlist does not belong to the song provider', source.providerId);
        }
        if (!(facadeHooks ? facadeHooks.canAddSongToPlaylist(song) : canAddSongToPlaylist(song))) {
            throw new OnlineProviderError('unsupported', 'Song provider does not support playlist track mutations', source.providerId);
        }
    }
    const provider = providerForCollection(playlist);
    if (provider.mutations?.canAddToPlaylist && !provider.mutations.canAddToPlaylist(playlist)) {
        throw new OnlineProviderError('unsupported', 'Playlist does not accept track mutations', playlist.providerId);
    }
    let sent = 0;
    try {
        for (; sent < songs.length; sent += PLAYLIST_ADD_BATCH) {
            const batch = songs.slice(sent, sent + PLAYLIST_ADD_BATCH);
            await (facadeHooks ? facadeHooks.updateCollectionTracks(playlist, 'add', batch) : updateCollectionTracks(playlist, 'add', batch));
        }
    } catch (error) {
        // The batches before this one are in the playlist: the account's list still has to hear of them.
        if (sent > 0) {
            console.warn('[Omni] Playlist add stopped part way', { providerId: playlist.providerId, added: sent, of: songs.length });
            void (facadeHooks ? facadeHooks.refreshProviderPlaylists(playlist.providerId) : accountReads.readPlaylists(playlist.providerId)).catch(() => undefined);
        }
        throw error;
    }
    try {
        await (facadeHooks ? facadeHooks.refreshProviderPlaylists(playlist.providerId) : accountReads.readPlaylists(playlist.providerId));
        if (playlist.isLiked === true && providerSupports(provider, 'likes')) {
            const userId = getProviderAccount(playlist.providerId)?.user?.id;
            if (userId !== undefined) {
                // A full liked list may be large: success does not wait for it.
                void readLikedSongIds(playlist.providerId, userId).catch((error: unknown) => {
                    console.warn('[Omni] Failed to refresh liked songs after playlist mutation', { providerId: playlist.providerId }, error);
                });
            }
        }
    } catch (error) {
        console.warn('[Omni] Failed to refresh provider playlists after mutation', { providerId: playlist.providerId }, error);
    }
};

export const addSongToPlaylist = async (song: SongResult, playlist: OmniCollection): Promise<void> => (
    addSongsToPlaylist([song], playlist)
);

// Makes a playlist on the songs' provider (the first song's: they are all of one) and puts them in it.
export const createPlaylistWithSongs = async (songs: SongResult[], name: string): Promise<void> => {
    if (songs.length === 0) {
        throw new OnlineProviderError('unsupported', 'Song provider does not make playlists');
    }
    const [song] = songs;
    const source = getPlaybackSourceRef(song);
    const mutations = source.kind === 'online' ? getOnlineMusicProvider(source.providerId)?.mutations : undefined;
    if (source.kind !== 'online' || !canCreatePlaylistForSong(song) || !mutations?.createPlaylist) {
        throw new OnlineProviderError('unsupported', 'Song provider does not make playlists', source.kind === 'online' ? source.providerId : undefined);
    }
    const playlist = await mutations.createPlaylist(name);
    try {
        await addSongsToPlaylist(songs, playlist);
    } catch (error) {
        // The playlist exists: it must show in the picker, or a second try makes a second one.
        void (facadeHooks ? facadeHooks.refreshProviderPlaylists(playlist.providerId) : accountReads.readPlaylists(playlist.providerId)).catch(() => undefined);
        throw error;
    }
};

// Makes a playlist on the song's provider and puts the song in it.
export const createPlaylistWithSong = async (song: SongResult, name: string): Promise<void> => (
    createPlaylistWithSongs([song], name)
);

// The start of a read of a collection's songs from its first page. For the signed-in account's
// liked list it answers with a note of the moment, to be handed back with the songs when the
// read is over (`endLikedListRead`); for any other collection, with null.
export const beginLikedListRead = (collection: OmniCollection): LikedListRead | null => {
    if (collection.isLiked !== true) return null;
    const account = getProviderAccount(collection.providerId);
    const userId = account?.user?.id;
    if (!account || userId === undefined || !providerSupports(getOnlineMusicProvider(collection.providerId), 'likes')) return null;
    // The account's own liked list stands in its library with the mark. A list that only
    // carries the mark (someone else's, say) is not taken for it.
    const isOwn = account.collections.some(own => (
        own.isLiked === true && own.type === collection.type && String(own.id) === String(collection.id)
    ));
    return isOwn ? beginLikedRead(collection.providerId, userId) : null;
};

// The end of a read of the liked list. `whole`: every page was read in one go, none failed,
// and the provider said the list ends there. The songs read meet what the account holds by the
// one rule (account/keptAfterRead.ts): read whole, a song that left the list elsewhere loses
// its heart here; not read whole, the list only adds hearts, and the songs in play are checked
// (account/likedChecks.ts). While a pressed song's request is unsettled, what was asked for is
// shown anyway.
export const endLikedListRead = (read: LikedListRead, songs: SongResult[], whole: boolean): void => {
    const ids: MediaId[] = [];
    for (const song of songs) {
        const source = likeSourceOf(song);
        if (source.kind === 'online' && source.providerId === read.providerId) ids.push(source.mediaId);
    }
    if (applyLikedIdsRead(read, { ids, whole }).changed) void persistProviderLikedSongIds(read.providerId);
};

// A moment at which the account shown may have been changed in the platform's own app
// (src/hooks/useAccountReads.ts tells of them). At the home screen its playlists are read
// again (accountRead.ts guards how often); whether the platform is asked for its liked songs
// is decided in account/readMoments.ts. Answers how the read of the playlists ended, 'not
// asked' where none was made. Never throws or rejects.
export const accountMoment = (moment: AccountMoment): Promise<AccountReadOutcome> => {
    const providerId = activeProviderId();
    const playlists = moment === 'home-entered' ? accountReads.readAtHome(providerId) : Promise.resolve<AccountReadOutcome>('not asked');
    void accountMoments(moment, providerId);
    return playlists;
};

// The songs being played and queued, the one playing first (src/hooks/useAccountReads.ts
// tells of them). Where a platform's liked list was not read to the end, their hearts are
// asked of the platform (account/likedChecks.ts). Never throws or rejects.
// A source that is not shown is not asked (its account is not read, plan §5.3).
export const songsInPlay = (songs: SongResult[]): void => {
    const inPlay: SongInPlay[] = [];
    for (const song of songs) {
        const source = likeSourceOf(song);
        if (source.kind === 'online' && isSourceShown(source.providerId)) inPlay.push({ providerId: source.providerId, mediaId: source.mediaId });
    }
    likedChecks.songsInPlay(inPlay);
};

export const canResolveCatalogRef: (song: UnifiedSong, kind: ProviderCatalogEntityKind) => boolean = song => {
    const source = getPlaybackSourceRef(song);
    if (source.kind !== 'online') return false;
    const catalog = getOnlineMusicProvider(source.providerId)?.catalog;
    return typeof catalog?.resolveSongCatalogRefs === 'function' || Boolean(catalog?.canResolveSongCatalogRefs?.(song));
};

export const resolveCatalogRefs = async (song: UnifiedSong): Promise<UnifiedSong> => {
    const source = getPlaybackSourceRef(song);
    if (source.kind !== 'online') return song;
    return getOnlineMusicProvider(source.providerId)?.catalog?.resolveSongCatalogRefs?.(song) ?? song;
};

// The catalog refs a song's album and artists open as at its provider (catalogRefs.ts), each
// with the name the song gives it, from one lookup. Only the kinds the provider has (its
// `albums` / `artists` capabilities); none for a song that is not online. May ask the provider.
export const getSongCatalogRefs = async (song: UnifiedSong): Promise<ProviderSongCatalogRefs> => {
    const source = getPlaybackSourceRef(song);
    if (source.kind !== 'online') return { album: null, artists: [] };
    const provider = getOnlineMusicProvider(source.providerId);
    return resolveSongCatalogRefSet(song, {
        album: providerSupports(provider, 'albums'),
        artists: providerSupports(provider, 'artists'),
    });
};

// ---- 平台后端的原始接口（OnlineRawRequestProvider）：调用平台专有能力的后备通道，只给 Folium 的
// 实验接口 platform.raw 用。omni 已有对应能力的接口，调用方应改用 omni（分类表的 `omni` 一列）。

// 这个平台能否直通：后端库的名字和版本，和宿主自己设置的参数名。不能直通回 null。
export const getRawRequestInfo = (
    providerId: OmniProviderId,
): { backend: { name: string; version: string }; reservedParams: readonly string[] } | null => {
    const raw = getOnlineMusicProvider(providerId)?.raw;
    return raw ? { backend: { name: raw.backend.name, version: raw.backend.version }, reservedParams: raw.reservedParams } : null;
};

// 一个接口在平台分类表里的那一行；不能直通的平台、表外的接口回 null。
export const describeRawEndpoint = (providerId: OmniProviderId, endpoint: string): ProviderRawEndpoint | null => (
    getOnlineMusicProvider(providerId)?.raw?.describeEndpoint(endpoint) ?? null
);

// 参数的取值有没有问题（平台的 checkParams，比如会拼进上游路径的参数只收数字）：有回一句说明，没有回 null。
// 调用方在发请求之前问，把问题当作参数错误报给它的调用方；requestProviderRaw 自己也会再挡一次。
export const checkRawParams = (
    providerId: OmniProviderId,
    endpoint: string,
    params: Record<string, JsonValue>,
): string | null => (
    getOnlineMusicProvider(providerId)?.raw?.checkParams?.(endpoint, params) ?? null
);

// 以当前登录的会话调用一个平台接口，回平台原始的 JSON，凭据字段（rawResponse.ts）已经剥掉。
// 权限由调用方查；这里再挡一次表外和永远拒绝的接口、宿主自己设置的参数、取值不合平台格式的参数（unsupported）。
// 分类表说接口要「当前用户」而调用方没给时，填上当前账号的用户 id；没有登录就是 auth-required。
export const requestProviderRaw = async (
    providerId: OmniProviderId,
    endpoint: string,
    params: Record<string, JsonValue>,
    signal: AbortSignal,
): Promise<JsonValue> => {
    const raw = getOnlineMusicProvider(providerId)?.raw;
    if (!raw) return unsupported(providerId, 'raw-requests');
    const rule = raw.describeEndpoint(endpoint);
    if (!rule || rule.access === 'denied') {
        throw new OnlineProviderError('unsupported', `${endpoint} is not open to raw requests`, providerId);
    }
    const reserved = Object.keys(params).find(name => raw.reservedParams.includes(name));
    if (reserved !== undefined) {
        throw new OnlineProviderError('unsupported', `The parameter ${reserved} is set by the host`, providerId);
    }
    const problem = raw.checkParams?.(endpoint, params) ?? null;
    if (problem !== null) {
        throw new OnlineProviderError('unsupported', `Refused parameters for ${endpoint}: ${problem}`, providerId);
    }
    let sent = params;
    if (rule.selfParam && !Object.hasOwn(params, rule.selfParam)) {
        const userId = getProviderAccount(providerId)?.user?.id;
        if (userId === undefined) {
            throw new OnlineProviderError('auth-required', `${endpoint} is about the signed-in account, and nobody is signed in`, providerId);
        }
        sent = { ...params, [rule.selfParam]: userId };
    }
    return withoutCredentials(await raw.request(endpoint, sent, signal), raw.credentialFields);
};
