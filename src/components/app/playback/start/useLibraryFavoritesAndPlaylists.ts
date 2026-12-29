import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { removeFromCache } from '../../../../services/db';
import {
    createFoliaPlaylistFromPickedSongs,
    toggleFoliaSongFavorite,
    toggleLocalSongFavorite,
} from '../../../../services/foliaPlaylist/foliaPlaylistService';
import { buildCanonicalLocalSongIdIndex } from '../../../../services/foliaPlaylist/localSongDuplicates';
import {
    getNavidromeConfig,
    isNavidromeSubsonicError,
    navidromeApi,
    toNavidromeErrorInfo,
} from '../../../../services/navidromeService';
import { onlineMutationFailureText } from '../../../../services/onlineMusic/failure/onlineMutationFailure';
import { omni } from '../../../../services/onlineMusic/omni';
import { getProviderCacheKey } from '../../../../services/onlineMusic/providerStorage';
import { useFoliaPlaylistsStore } from '../../../../stores/useFoliaPlaylistsStore';
import { useLibraryStore } from '../../../../stores/useLibraryStore';
import { type OnlineProviderAccountState, useOnlineProviderAccountStore } from '../../../../stores/useOnlineProviderAccountStore';
import { usePlaybackStore } from '../../../../stores/usePlaybackStore';
import { useSearchNavigationStore } from '../../../../stores/useSearchNavigationStore';
import { setStatusMessage as setStatusMsg } from '../../../../stores/useStatusMessageStore';
import type { LocalSong, SongResult } from '../../../../types';
import type { FoliaPlaylistSummary } from '../../../../types/foliaPlaylist';
import type { ProviderCollection } from '../../../../types/onlineMusic';
import {
    getPlaybackSongKey,
    getPlaybackSourceRef,
    isLocalPlaybackSong,
    isNavidromePlaybackSong,
    isStagePlaybackSong,
    resolveNavidromePlaybackCarrier,
} from '../../../../utils/appPlaybackGuards';
import { likesGoToFolia } from '../../../../utils/foliaHeart';
import { foliaLocalSongKey } from '../../../../utils/foliaPlaylistEntries';
import { createLikePresses } from '../../../../utils/likePresses';
import { formatNavidromeErrorMessage } from '../../../../utils/navidromeErrorText';

// src/components/app/playback/start/useLibraryFavoritesAndPlaylists.ts

// The presses on a Navidrome song's star, by the song's id. (An online song's go through omni.)
const navidromeStarPresses = createLikePresses({ name: 'navidrome' });
// The runs of like requests whose failure the heart has said already: one failure, one message.
const failedLikeRunsSaid = new WeakSet<Promise<unknown>>();

// Navidrome ids of the picked songs; throws unless every one is a Navidrome song and a server is set.
const resolveNavidromeSongIds = (songs: SongResult[]) => {
    const ids = songs.map(song => (isNavidromePlaybackSong(song) ? resolveNavidromePlaybackCarrier(song)?.navidromeData.id : undefined));
    if (ids.length === 0 || ids.some(id => !id)) {
        throw new Error('Picked songs are not all Navidrome songs');
    }
    const config = getNavidromeConfig();
    if (!config) {
        throw new Error('Navidrome is not configured');
    }
    return { config, ids: ids as string[] };
};

export type UseLibraryFavoritesAndPlaylistsParams = {
    localSongs: LocalSong[];
    localPlaylists: readonly FoliaPlaylistSummary[];
    resolveLocalSongRecord: (song: SongResult | null | undefined) => LocalSong | undefined;
    resolveLatestLocalSongRecord: (song: SongResult | null | undefined) => Promise<LocalSong | undefined>;
};

// Manages Folia/Navidrome/online playlist writes and multi-source favorite heart toggles.
export function useLibraryFavoritesAndPlaylists({
    localSongs,
    localPlaylists,
    resolveLocalSongRecord,
    resolveLatestLocalSongRecord,
}: UseLibraryFavoritesAndPlaylistsParams) {
    const { t } = useTranslation();
    const currentSong = usePlaybackStore(state => state.currentSong);
    const playQueue = usePlaybackStore(state => state.playQueue);
    const starredNavidromeSongIds = useLibraryStore(state => state.starredNavidromeSongIds);
    const setStarredNavidromeSongIds = useLibraryStore(state => state.setStarredNavidromeSongIds);
    // 红心的点亮状态只要 key：store 里常驻的那一份（只读主键，不读条目）。
    const favoriteSongKeys = useFoliaPlaylistsStore(state => state.favoriteKeys);

    const favoritePlaylist = useMemo(
        () => localPlaylists.find(playlist => playlist.isFavorite) ?? null,
        [localPlaylists],
    );

    // 同一文件被导入两次时，歌单里留下的是 canonical 那一份的 id，而播放中的可能是另一份副本。
    const canonicalLocalSongIds = useMemo(() => buildCanonicalLocalSongIdIndex(localSongs), [localSongs]);

    // 红心归 Folia 管的歌（本地歌、没有账号收藏能力的音源的歌，utils/foliaHeart）是不是在「我喜欢的音乐」里。
    const isFoliaSongLiked = useCallback((song: SongResult | null) => {
        if (!song || !favoritePlaylist) {
            return false;
        }
        if (!isLocalPlaybackSong(song)) {
            return favoriteSongKeys.has(getPlaybackSongKey(song));
        }

        const songId = song.localRef.songId;
        return favoriteSongKeys.has(foliaLocalSongKey(canonicalLocalSongIds.get(songId) ?? songId));
    }, [canonicalLocalSongIds, favoriteSongKeys, favoritePlaylist]);

    // 把当前队列存成一张 Folia 歌单：任何来源的队列都行（一张歌单里可以混着各个来源），舞台歌不收。
    // 一首都收不进时抛错。歌单的列表不用在这里重读：服务写完会通知 useFoliaPlaylistsStore。
    const saveCurrentQueueAsPlaylist = useCallback(async (name: string) => {
        const trimmedName = name.trim();
        if (!trimmedName) {
            throw new Error('Playlist name is empty');
        }
        await createFoliaPlaylistFromPickedSongs(trimmedName, playQueue);
    }, [playQueue]);

    // The four below take the songs the picker was asked for: the shown song (which during a blend is
    // not the store's current song), or the ones a scratchpad group or a library card asked for. They
    // are the source pane's, so all of one source; the Folia pane writes through the playlist service itself.
    const addPickedSongsToOnlinePlaylist = useCallback(async (playlist: ProviderCollection, songs: SongResult[]) => {
        const refused = songs.find(song => !omni.canAddSongToPlaylist(song));
        if (refused) {
            const source = getPlaybackSourceRef(refused);
            const provider = source.kind === 'online' ? omni.getProviderLabel(source.providerId) : '';
            setStatusMsg({
                type: 'info',
                text: t('status.providerPlaylistMutationUnavailable').replace('{{provider}}', provider),
            });
            return;
        }
        try {
            await omni.addSongsToPlaylist(songs, playlist);
        } finally {
            // A long add can stop after some batches went in: the cached list is stale either way.
            await removeFromCache(getProviderCacheKey(playlist.providerId, `playlist_tracks_${playlist.id}`));
            await removeFromCache(getProviderCacheKey(playlist.providerId, `playlist_detail_${playlist.id}`));
        }
        setStatusMsg({ type: 'success', text: t('status.playlistUpdated') || '' });
    }, [t]);

    const createOnlinePlaylistWithSongs = useCallback(async (name: string, songs: SongResult[]) => {
        const trimmedName = name.trim();
        if (!trimmedName) {
            throw new Error('Playlist name is empty');
        }

        await omni.createPlaylistWithSongs(songs, trimmedName);
        setStatusMsg({ type: 'success', text: t('status.playlistUpdated') || '' });
    }, [t]);

    const addPickedSongsToNavidromePlaylist = useCallback(async (playlistId: string, songs: SongResult[]) => {
        const { config, ids } = resolveNavidromeSongIds(songs);
        await navidromeApi.updatePlaylistOrThrow(config, playlistId, {
            songIdsToAdd: ids,
        });
        useSearchNavigationStore.getState().invalidateSearchCache('navidrome');
        setStatusMsg({ type: 'success', text: t('status.playlistUpdated') || '' });
    }, [t]);

    const createNavidromePlaylistWithSongs = useCallback(async (name: string, songs: SongResult[]) => {
        const { config, ids } = resolveNavidromeSongIds(songs);
        await navidromeApi.createPlaylistOrThrow(config, name, ids);
        useSearchNavigationStore.getState().invalidateSearchCache('navidrome');
        setStatusMsg({ type: 'success', text: t('status.playlistUpdated') || '' });
    }, [t]);

    const handleLike = useCallback(async () => {
        if (!currentSong) return;

        if (isStagePlaybackSong(currentSong)) {
            setStatusMsg({ type: 'info', text: t('status.stageLikeUnavailable') || '' });
            return;
        }

        const localSong = resolveLocalSongRecord(currentSong);
        if (isLocalPlaybackSong(currentSong) && localSong) {
            // 进还是出由服务在事务里定：这里的那份歌单要等重读，连按两下时按它算会两下都算成「放进」。
            try {
                const nextLiked = await toggleLocalSongFavorite(localSong);
                setStatusMsg({ type: 'success', text: nextLiked ? t('status.liked') : (t('status.unliked') || '') });
            } catch (error) {
                console.error('[Like] Failed to update local favorite playlist', error);
                setStatusMsg({ type: 'error', text: t('status.likeFailed') });
            }
            return;
        }

        if (isNavidromePlaybackSong(currentSong)) {
            const navidromeSong = resolveNavidromePlaybackCarrier(currentSong);
            if (!navidromeSong) return;

            const config = getNavidromeConfig();
            if (!config) {
                setStatusMsg({ type: 'error', text: t('navidrome.notConfigured') || '' });
                return;
            }

            const songId = navidromeSong.navidromeData.id;
            // What is shown is the starred set itself, so before a run it is what Navidrome holds.
            const starredBefore = starredNavidromeSongIds.has(songId);
            const showStarred = (starred: boolean) => setStarredNavidromeSongIds(prev => {
                if (prev.has(songId) === starred) return prev;
                const next = new Set(prev);
                if (starred) next.add(songId);
                else next.delete(songId);
                return next;
            });

            // The star and its message answer at once; the request goes out after, one at a time
            // for a song, and a press made meanwhile is sent when it is over (likePresses.ts).
            const press = navidromeStarPresses.press(songId, !starredBefore, async starred => {
                if (starred) {
                    await navidromeApi.starOrThrow(config, songId);
                } else {
                    await navidromeApi.unstarOrThrow(config, songId);
                }
            });
            showStarred(press.wanted);
            setStatusMsg({
                type: 'success',
                text: press.wanted ? t('status.liked') : (t('status.unliked') || ''),
            });
            if (!press.joined) {
                void press.settled.then(outcome => {
                    // The starred set may have been read from Navidrome again meanwhile, so what
                    // it took is written once more.
                    if (outcome.ok) return showStarred(outcome.liked);
                    // Back to what Navidrome holds: the last state it took in this run, or the
                    // one from before the first press where it took none.
                    const held = outcome.confirmed ?? starredBefore;
                    showStarred(held);
                    console.warn(`[Like] navidrome:${songId} put back: it shows ${held ? 'liked' : 'not liked'} again, which is what Navidrome holds`, outcome.error);
                    const errorText = isNavidromeSubsonicError(outcome.error)
                        ? formatNavidromeErrorMessage(toNavidromeErrorInfo(outcome.error), t)
                        : (t('status.likeFailed') || '');
                    setStatusMsg({ type: 'error', text: errorText });
                });
            }
            return;
        }

        const sourceRef = getPlaybackSourceRef(currentSong);
        if (sourceRef.kind !== 'online') {
            setStatusMsg({ type: 'error', text: t('status.likeFailed') });
            return;
        }
        // 这个音源没有账号收藏能力：红心记在 Folia 的「我喜欢的音乐」里（规格 §7）。
        if (likesGoToFolia(currentSong)) {
            try {
                const nextLiked = await toggleFoliaSongFavorite(currentSong);
                setStatusMsg({ type: 'success', text: nextLiked ? t('status.liked') : (t('status.unliked') || '') });
            } catch (error) {
                console.error('[Like] Failed to update the Folia favorite playlist', error);
                setStatusMsg({ type: 'error', text: t('status.likeFailed') });
            }
            return;
        }
        if (!omni.canLikeSong(currentSong)) {
            setStatusMsg({
                type: 'info',
                text: t('status.providerLikeUnavailable')
                    .replace('{{provider}}', omni.getProviderLabel(sourceRef.providerId)),
            });
            return;
        }
        try {
            // The heart and its message answer at once; omni sends the request after and shows
            // what the account holds again if it fails. Every press waits for the run's end (a
            // run may have been begun elsewhere, by the liked list's own removal), and the first
            // to hear of a failure says it: one failure, one message.
            const press = omni.pressSongLike(currentSong);
            setStatusMsg({ type: 'success', text: press.wanted ? t('status.liked') : t('status.unliked') || 'Removed from Liked' });
            void press.settled.then(outcome => {
                if (outcome.ok || failedLikeRunsSaid.has(press.settled)) return;
                failedLikeRunsSaid.add(press.settled);
                console.error('[Like] Like failed', outcome.error);
                setStatusMsg({ type: 'error', text: onlineMutationFailureText(outcome.error, t('status.likeFailed'), t) });
            });
        } catch (error) {
            console.error('[Like] Like failed', error);
            setStatusMsg({ type: 'error', text: onlineMutationFailureText(error, t('status.likeFailed'), t) });
        }
    }, [
        currentSong,
        resolveLocalSongRecord,
        starredNavidromeSongIds,
        setStarredNavidromeSongIds,
        t,
    ]);

    // Explicitly toggles Folia's local favorite playlist without mutating any cloud provider account.
    const handleToggleLocalFavorite = useCallback(async () => {
        if (!currentSong) return;

        if (isStagePlaybackSong(currentSong)) {
            setStatusMsg({ type: 'info', text: t('status.stageLikeUnavailable') || '' });
            return;
        }

        try {
            if (isLocalPlaybackSong(currentSong)) {
                const localSong = resolveLocalSongRecord(currentSong) ?? await resolveLatestLocalSongRecord(currentSong);
                if (!localSong) {
                    setStatusMsg({ type: 'error', text: t('status.likeFailed') });
                    return;
                }
                const nextLiked = await toggleLocalSongFavorite(localSong);
                setStatusMsg({
                    type: 'success',
                    text: nextLiked ? t('android.likes.localAdded') : t('android.likes.localRemoved'),
                });
                return;
            }

            const nextLiked = await toggleFoliaSongFavorite(currentSong);
            setStatusMsg({
                type: 'success',
                text: nextLiked ? t('android.likes.localAdded') : t('android.likes.localRemoved'),
            });
        } catch (error) {
            console.error('[Like] Failed to update local favorite playlist', error);
            setStatusMsg({ type: 'error', text: t('status.likeFailed') });
        }
    }, [currentSong, resolveLatestLocalSongRecord, resolveLocalSongRecord, t]);

    // Explicitly toggles the online provider cloud heart without touching Folia's local favorites.
    const handleToggleCloudLike = useCallback(() => {
        if (!currentSong) return;

        if (isStagePlaybackSong(currentSong)) {
            setStatusMsg({ type: 'info', text: t('status.stageLikeUnavailable') || '' });
            return;
        }

        const sourceRef = getPlaybackSourceRef(currentSong);
        if (sourceRef.kind !== 'online') {
            setStatusMsg({ type: 'info', text: t('android.likes.cloudRequiresOnline') });
            return;
        }

        const providerLabel = omni.getProviderLabel(sourceRef.providerId);
        if (!omni.canLikeSong(currentSong)) {
            setStatusMsg({
                type: 'info',
                text: t('status.providerLikeUnavailable').replace('{{provider}}', providerLabel),
            });
            return;
        }

        const accounts: Partial<Record<string, OnlineProviderAccountState>> = useOnlineProviderAccountStore.getState().accounts;
        const account = accounts[sourceRef.providerId];
        if (account?.status !== 'authenticated' || !account.user) {
            setStatusMsg({
                type: 'info',
                text: t('android.likes.cloudRequiresSignIn', { provider: providerLabel }),
            });
            return;
        }

        try {
            const press = omni.pressSongLike(currentSong);
            setStatusMsg({
                type: 'success',
                text: press.wanted
                    ? t('android.likes.cloudAdded', { provider: providerLabel })
                    : t('android.likes.cloudRemoved', { provider: providerLabel }),
            });
            void press.settled.then(outcome => {
                if (outcome.ok || failedLikeRunsSaid.has(press.settled)) return;
                failedLikeRunsSaid.add(press.settled);
                console.error('[Like] Cloud like request failed', outcome.error);
                setStatusMsg({ type: 'error', text: onlineMutationFailureText(outcome.error, t('status.likeFailed'), t) });
            });
        } catch (error) {
            console.error('[Like] Cloud like request failed', error);
            setStatusMsg({ type: 'error', text: onlineMutationFailureText(error, t('status.likeFailed'), t) });
        }
    }, [currentSong, t]);

    return {
        isFoliaSongLiked,
        saveCurrentQueueAsPlaylist,
        addPickedSongsToOnlinePlaylist,
        createOnlinePlaylistWithSongs,
        addPickedSongsToNavidromePlaylist,
        createNavidromePlaylistWithSongs,
        handleLike,
        handleToggleLocalFavorite,
        handleToggleCloudLike,
    };
}
