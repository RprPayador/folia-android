import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { getLocalSongs } from '../../../../services/db';
import { getLocalLibraryCatalogSnapshot } from '../../../../services/localLibraryEntityRepository';
import { buildLocalQueue } from '../../../../services/playbackAdapters';
import { useFoliaPlaylistsStore } from '../../../../stores/useFoliaPlaylistsStore';
import { useLyricSettingsStore } from '../../../../stores/useLyricSettingsStore';
import {
    setActiveLocalLyricsSource,
    setCachedCoverUrl,
    setCurrentLineIndex,
    setCurrentSong,
    setPlayQueue,
    usePlaybackStore,
} from '../../../../stores/usePlaybackStore';
import { useSearchNavigationStore } from '../../../../stores/useSearchNavigationStore';
import type { LocalSong, LyricData, SongResult } from '../../../../types';
import {
    getPlaybackSongKey,
    isLocalPlaybackSong,
    isSamePlaybackSong,
} from '../../../../utils/appPlaybackGuards';
import { isSameLocalSongRecord } from '../../../../utils/localSongRecordEquality';
import { resolveLocalSongLyrics } from '../../../../utils/lyrics/localSongLyrics';
import { askedSongKeyRef, replaceShownSong } from '../currentSong';

// src/components/app/playback/start/useLocalLibraryCatalog.ts

type SetState<T> = Dispatch<SetStateAction<T>>;

const isBlobObjectUrl = (url: string | null | undefined): url is string => (
    typeof url === 'string' && url.startsWith('blob:')
);

export type UseLocalLibraryCatalogParams = {
    setLyrics: (nextLyrics: LyricData | null) => void;
    setIsLyricsLoading: SetState<boolean>;
    shouldAutoPlayRef: RefObject<boolean>;
};

// Manages local library records, Folia playlists, local cover blob URL lifecycle, and refresh reconciliation.
export function useLocalLibraryCatalog({
    setLyrics,
    setIsLyricsLoading,
    shouldAutoPlayRef,
}: UseLocalLibraryCatalogParams) {
    const currentSong = usePlaybackStore(state => state.currentSong);
    const [localSongs, setLocalSongs] = useState<LocalSong[]>([]);
    // 本地页签里的歌单就是 Folia 聚合歌单（旧的本地歌单已并进去）；数据在 useFoliaPlaylistsStore，改完会自己重读。
    const localPlaylists = useFoliaPlaylistsStore(state => state.playlists);
    const managedCachedCoverObjectUrlRef = useRef<string | null>(null);

    const resolveLocalSongRecord = useCallback((song: SongResult | null | undefined): LocalSong | undefined => {
        const songId = isLocalPlaybackSong(song) ? song.localRef.songId : undefined;
        return songId ? localSongs.find(localSong => localSong.id === songId) : undefined;
    }, [localSongs]);

    // `localSongs` only refreshes on explicit reloads, so a panel action can otherwise spread a
    // record that predates the last write and persist it back over the newer fields.
    const resolveLatestLocalSongRecord = useCallback(async (song: SongResult | null | undefined): Promise<LocalSong | undefined> => {
        const songId = isLocalPlaybackSong(song) ? song.localRef.songId : undefined;
        if (!songId) return undefined;
        try {
            const songs = await getLocalSongs();
            return songs.find(localSong => localSong.id === songId) ?? resolveLocalSongRecord(song);
        } catch (error) {
            console.error('[LocalLibrary] Failed to reload local song record:', error);
            return resolveLocalSongRecord(song);
        }
    }, [resolveLocalSongRecord]);

    const revokeManagedCachedCoverObjectUrl = useCallback(() => {
        if (managedCachedCoverObjectUrlRef.current) {
            URL.revokeObjectURL(managedCachedCoverObjectUrlRef.current);
            managedCachedCoverObjectUrlRef.current = null;
        }
    }, []);

    const setManagedCachedCoverUrl = useCallback((nextUrl: string | null) => {
        const previousUrl = managedCachedCoverObjectUrlRef.current;
        if (previousUrl && previousUrl !== nextUrl) {
            URL.revokeObjectURL(previousUrl);
            managedCachedCoverObjectUrlRef.current = null;
        }

        if (isBlobObjectUrl(nextUrl)) {
            managedCachedCoverObjectUrlRef.current = nextUrl;
        }

        setCachedCoverUrl(nextUrl);
    }, []);

    useEffect(() => {
        return () => {
            revokeManagedCachedCoverObjectUrl();
        };
    }, [revokeManagedCachedCoverObjectUrl]);

    useEffect(() => {
        if (!isLocalPlaybackSong(currentSong)) {
            revokeManagedCachedCoverObjectUrl();
        }
    }, [currentSong, revokeManagedCachedCoverObjectUrl]);

    const loadLocalSongs = useCallback(async () => {
        try {
            const songs = await getLocalSongs();
            setLocalSongs(songs);
        } catch (error) {
            console.error('[LocalLibrary] Failed to load local songs:', error);
        }
    }, []);

    // 按 id 把给定的最新记录换进 localSongs，不重读整张 local_music 表。
    // 内容与状态里那条相同的记录不换（库里读回的总是新对象，只比引用会每次都换），没有实际替换时保持原数组：
    // localSongs 的引用一变，useLocalLibraryCatalog 就要整表重读目录，曲库视图也跟着重算。
    const patchLocalSongsInState = useCallback((records: LocalSong[]) => {
        if (records.length === 0) return;
        const recordsById = new Map(records.map(record => [record.id, record]));
        setLocalSongs(previous => {
            let next: LocalSong[] | null = null;
            for (let index = 0; index < previous.length; index += 1) {
                const song = previous[index];
                const record = recordsById.get(song.id);
                if (!record || isSameLocalSongRecord(record, song)) continue;
                if (!next) next = previous.slice();
                next[index] = record;
            }
            return next ?? previous;
        });
    }, []);

    const loadFoliaPlaylists = useCallback(() => useFoliaPlaylistsStore.getState().refresh(), []);

    const onRefreshLocalSongs = useCallback(async () => {
        let songs: LocalSong[];
        let catalog: Awaited<ReturnType<typeof getLocalLibraryCatalogSnapshot>>;
        try {
            [songs, catalog] = await Promise.all([
                getLocalSongs(),
                getLocalLibraryCatalogSnapshot(),
                loadFoliaPlaylists(),
            ]);
        } catch (error) {
            console.error('[LocalLibrary] Failed to refresh local songs; keeping current library and queue intact', error);
            return;
        }
        useSearchNavigationStore.getState().invalidateSearchCache('local');
        setLocalSongs(songs);
        const songsById = new Map(songs.map(song => [song.id, song]));
        const rebuild = (snapshot: SongResult): SongResult | null => {
            if (!isLocalPlaybackSong(snapshot)) return snapshot;
            const localSong = songsById.get(snapshot.localRef.songId);
            return localSong ? buildLocalQueue([localSong], undefined, catalog)[0] || null : null;
        };
        const playingBefore = usePlaybackStore.getState().currentSong;
        if (playingBefore && !rebuild(playingBefore)) {
            // The playing local file is no longer in the library: no song is shown. Its load, if one
            // is still running, stops at its next check and never clears these two itself. Where
            // another song was asked for meanwhile, the two are that play's and stay.
            const stillAskedFor = askedSongKeyRef.current === getPlaybackSongKey(playingBefore);
            replaceShownSong(playingBefore, null);
            if (stillAskedFor) {
                setIsLyricsLoading(false);
                shouldAutoPlayRef.current = false;
            }
        } else {
            setCurrentSong(previous => previous ? rebuild(previous) : null);
        }
        setPlayQueue(previous => previous.map(rebuild).filter((song): song is SongResult => Boolean(song)));

        // The playing song marked as instrumental or unmarked (the match window, the library, the command
        // palette): its lyrics change where they are, without playing it again.
        if (!isLocalPlaybackSong(playingBefore)) return;
        const record = songsById.get(playingBefore.localRef.songId);
        const rebuilt = rebuild(playingBefore);
        if (!record || !rebuilt || Boolean(rebuilt.isPureMusic) === Boolean(playingBefore.isPureMusic)) return;
        const resolvedLyrics = await resolveLocalSongLyrics(record, useLyricSettingsStore.getState().localLyricsPriority);
        const shown = usePlaybackStore.getState();
        if (!isSamePlaybackSong(shown.currentSong, playingBefore)) return;
        // The screen has this source and these lyrics or none already (a stale flag in a snapshot
        // "flipping"): nothing changes, so the current line is not cleared.
        if (resolvedLyrics.source === shown.activeLocalLyricsSource
            && Boolean(resolvedLyrics.lyrics?.lines.length) === Boolean(shown.lyrics?.lines.length)) return;
        setLyrics(resolvedLyrics.lyrics);
        setActiveLocalLyricsSource(resolvedLyrics.source);
        setCurrentLineIndex(-1);
    }, [loadFoliaPlaylists, setIsLyricsLoading, setLyrics, shouldAutoPlayRef]);

    return {
        localSongs,
        localPlaylists,
        revokeManagedCachedCoverObjectUrl,
        setManagedCachedCoverUrl,
        resolveLocalSongRecord,
        resolveLatestLocalSongRecord,
        loadLocalSongs,
        patchLocalSongsInState,
        loadFoliaPlaylists,
        onRefreshLocalSongs,
    };
}
