import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { List, type RowComponentProps } from 'react-window';
import { ArrowLeft, Disc3, Loader2, Music2, Play, RefreshCw } from 'lucide-react';
import type { LocalSong, SongResult } from '../../types';
import type { OmniCollection, ProviderCollection } from '../../types/onlineMusic';
import { omni } from '../../services/onlineMusic/omni';
import { getFoliaPlaylist } from '../../services/foliaPlaylist/foliaPlaylistService';
import { buildLocalEntrySong } from '../../services/foliaPlaylist/foliaPlaylistRows';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import { getSongTag } from '../../services/onlineMusic/songAvailability';
import { getSongArtistLabel, getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import { getPlaybackSongKey, getPlaybackSourceRef } from '../../utils/appPlaybackGuards';

// Responsive playlist and album track list pane for Tab S8 Ultra split view and mobile sheets.

const TRACKS_PAGE_SIZE = 100;
const HERO_COVER_PX = 256;
const TRACK_THUMB_PX = 96;
const TRACK_ROW_HEIGHT = 66;
const HERO_ROW_HEIGHT_WIDE = 164;
const HERO_ROW_HEIGHT_COMPACT = 188;
const FOOTER_BASE_HEIGHT = 144;
const FOOTER_LOAD_MORE_EXTRA = 56;

interface AndroidCollectionDetailProps {
    collection: ProviderCollection;
    providerId: string;
    localSongs?: readonly LocalSong[];
    currentTrack?: SongResult | null;
    isDaylight: boolean;
    isSplitPane: boolean;
    onPlaySong: (song: SongResult, playlistCtx?: SongResult[]) => void;
    onClose: () => void;
}

const formatDuration = (durationMs?: number): string => {
    if (!durationMs || !Number.isFinite(durationMs) || durationMs <= 0) return '';
    const totalSeconds = Math.floor(durationMs / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
};

interface DetailTrackRowProps {
    song: SongResult;
    index: number;
    isActive: boolean;
    unknownArtistLabel: string;
    sourceBadgeLabel?: string | null;
    statusTagLabel?: string | null;
    subtleText: string;
    activeRow: string;
    rowHover: string;
    onPlay: (song: SongResult) => void;
}

const DetailTrackRow = React.memo(function DetailTrackRow({
    song,
    index,
    isActive,
    unknownArtistLabel,
    sourceBadgeLabel,
    statusTagLabel,
    subtleText,
    activeRow,
    rowHover,
    onPlay,
}: DetailTrackRowProps) {
    const thumbUrl = getSongCoverUrl(song);
    const sizedThumb = thumbUrl ? getSizedCoverUrl(thumbUrl, TRACK_THUMB_PX) : '';
    const artistLabel = getSongArtistLabel(song) || unknownArtistLabel;
    const durationLabel = formatDuration(song.durationMs);

    return (
        <button
            type="button"
            onClick={() => onPlay(song)}
            data-testid="android-track-row"
            className={`android-list-row flex h-[60px] w-full items-center gap-3 rounded-2xl px-2.5 py-2 text-left transition-colors ${isActive ? activeRow : rowHover}`}
        >
            <span className={`w-7 shrink-0 text-center text-xs font-medium tabular-nums sm:text-sm ${isActive ? 'font-bold' : subtleText}`}>
                {index + 1}
            </span>
            <div className="h-11 w-11 shrink-0 overflow-hidden rounded-xl bg-white/5">
                {sizedThumb ? (
                    <img
                        src={sizedThumb}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full object-cover"
                    />
                ) : (
                    <div className="flex h-full w-full items-center justify-center opacity-35">
                        <Music2 size={16} />
                    </div>
                )}
            </div>
            <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-sm font-medium sm:text-[15px]">
                        {song.name}
                    </span>
                    {sourceBadgeLabel && (
                        <span className="shrink-0 rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] font-medium opacity-80">
                            {sourceBadgeLabel}
                        </span>
                    )}
                    {statusTagLabel && (
                        <span
                            data-testid="android-track-status-tag"
                            className="shrink-0 rounded-md border border-amber-400/35 bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300"
                        >
                            {statusTagLabel}
                        </span>
                    )}
                </div>
                <div className={`truncate text-xs sm:text-[13px] ${subtleText}`}>
                    {artistLabel}
                </div>
            </div>
            {durationLabel && (
                <span className={`shrink-0 text-xs tabular-nums sm:text-[13px] ${subtleText}`}>
                    {durationLabel}
                </span>
            )}
        </button>
    );
});

interface DetailListRowProps {
    tracks: SongResult[];
    currentSongKey: string | null;
    unknownArtistLabel: string;
    showTrackSourceBadges: boolean;
    localSourceLabel: string;
    unavailableTagLabel: string;
    videoTagLabel: string;
    subtleText: string;
    activeRow: string;
    rowHover: string;
    hasMore: boolean;
    isLoadingMore: boolean;
    refreshLabel: string;
    heroNode: React.ReactNode;
    onPlayTrack: (song: SongResult) => void;
    onLoadMore: () => void;
}

const resolveTrackSourceBadge = (song: SongResult, localLabel: string): string | null => {
    const ref = getPlaybackSourceRef(song);
    if (ref.kind === 'local') return localLabel;
    if (ref.kind === 'online') return omni.getProviderLabel(ref.providerId);
    if (ref.kind === 'navidrome') return 'Navidrome';
    return null;
};

const DetailListRow = ({
    index,
    style,
    tracks,
    currentSongKey,
    unknownArtistLabel,
    showTrackSourceBadges,
    localSourceLabel,
    unavailableTagLabel,
    videoTagLabel,
    subtleText,
    activeRow,
    rowHover,
    hasMore,
    isLoadingMore,
    refreshLabel,
    heroNode,
    onPlayTrack,
    onLoadMore,
}: RowComponentProps<DetailListRowProps>): React.ReactElement | null => {
    if (index === 0) {
        return (
            <div style={style} className="px-4">
                {heroNode}
            </div>
        );
    }
    const trackIndex = index - 1;
    if (trackIndex < tracks.length) {
        const song = tracks[trackIndex];
        const songKey = getPlaybackSongKey(song);
        const isActive = currentSongKey !== null && songKey === currentSongKey;
        const sourceBadgeLabel = showTrackSourceBadges ? resolveTrackSourceBadge(song, localSourceLabel) : null;
        const statusTagLabel = getSongTag(song, { unavailable: unavailableTagLabel, video: videoTagLabel }) || null;
        return (
            <div style={style} className="px-4 pb-1.5">
                <DetailTrackRow
                    song={song}
                    index={trackIndex}
                    isActive={isActive}
                    unknownArtistLabel={unknownArtistLabel}
                    sourceBadgeLabel={sourceBadgeLabel}
                    statusTagLabel={statusTagLabel}
                    subtleText={subtleText}
                    activeRow={activeRow}
                    rowHover={rowHover}
                    onPlay={onPlayTrack}
                />
            </div>
        );
    }
    return (
        <div style={style} className="px-4">
            {hasMore && (
                <div className="flex justify-center pt-4">
                    <button
                        type="button"
                        disabled={isLoadingMore}
                        onClick={onLoadMore}
                        className="android-touch-target inline-flex items-center gap-2 rounded-full bg-white/10 px-5 text-sm font-medium"
                    >
                        {isLoadingMore && <Loader2 size={15} className="animate-spin" />}
                        <span>{refreshLabel}</span>
                    </button>
                </div>
            )}
        </div>
    );
};

const AndroidCollectionDetailInner: React.FC<AndroidCollectionDetailProps> = ({
    collection,
    providerId,
    localSongs = [],
    currentTrack,
    isDaylight,
    isSplitPane,
    onPlaySong,
    onClose,
}) => {
    const { t } = useTranslation();
    const [tracks, setTracks] = useState<SongResult[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [isLoadingMore, setIsLoadingMore] = useState(false);
    const [hasError, setHasError] = useState(false);
    const [hasMore, setHasMore] = useState(false);
    const [nextOffset, setNextOffset] = useState(0);
    const [listWidth, setListWidth] = useState(436);
    const requestGenRef = useRef(0);
    const tracksRef = useRef(tracks);
    tracksRef.current = tracks;
    const localSongsRef = useRef(localSongs);
    localSongsRef.current = localSongs;

    const effectiveProviderId = collection.providerId || providerId;

    const buildOmniCollection = useCallback((): OmniCollection => ({
        ...collection,
        providerId: effectiveProviderId,
    }), [collection, effectiveProviderId]);

    const loadInitial = useCallback(async () => {
        const gen = ++requestGenRef.current;
        setIsLoading(true);
        setHasError(false);
        setTracks([]);
        setHasMore(false);
        setNextOffset(0);
        try {
            if (collection.type === 'folia_playlist') {
                const playlist = await getFoliaPlaylist(String(collection.id));
                if (requestGenRef.current !== gen) return;
                const entrySongs = playlist ? playlist.entries.map(entry => entry.song) : [];
                setTracks(entrySongs);
                setHasMore(false);
                setNextOffset(entrySongs.length);
            } else if (collection.type === 'local_all' || collection.type === 'local_album') {
                const albumFilter = typeof collection.providerData?.localAlbumName === 'string'
                    ? collection.providerData.localAlbumName
                    : null;
                const matched = collection.type === 'local_album' && albumFilter !== null
                    ? localSongsRef.current.filter(song => (
                        (song.onlineMetadata?.album?.name || song.importedMetadata.albumName || '') === albumFilter
                    ))
                    : localSongsRef.current;
                const converted = matched.map(buildLocalEntrySong);
                if (requestGenRef.current !== gen) return;
                setTracks(converted);
                setHasMore(false);
                setNextOffset(converted.length);
            } else if (collection.type === 'daily_recommendations') {
                const dailySongs = await omni.getProviderDailySongs(effectiveProviderId);
                if (requestGenRef.current !== gen) return;
                setTracks(dailySongs);
                setHasMore(false);
                setNextOffset(dailySongs.length);
            } else {
                const page = await omni.getCollectionTracks(buildOmniCollection(), { limit: TRACKS_PAGE_SIZE, offset: 0 });
                if (requestGenRef.current !== gen) return;
                setTracks(page.items);
                setHasMore(page.hasMore);
                setNextOffset(page.nextOffset);
            }
        } catch (error) {
            console.warn('[AndroidCollectionDetail] Failed to load collection tracks', error);
            if (requestGenRef.current === gen) {
                setHasError(true);
            }
        } finally {
            if (requestGenRef.current === gen) {
                setIsLoading(false);
            }
        }
    }, [buildOmniCollection, collection.id, collection.providerData?.localAlbumName, collection.type, effectiveProviderId]);

    useEffect(() => {
        void loadInitial();
    }, [loadInitial]);

    const loadMore = useCallback(async () => {
        if (isLoadingMore || !hasMore) return;
        const gen = requestGenRef.current;
        setIsLoadingMore(true);
        try {
            const page = await omni.getCollectionTracks(buildOmniCollection(), { limit: TRACKS_PAGE_SIZE, offset: nextOffset });
            if (requestGenRef.current !== gen) return;
            setTracks(prev => [...prev, ...page.items]);
            setHasMore(page.hasMore);
            setNextOffset(page.nextOffset);
        } catch (error) {
            console.warn('[AndroidCollectionDetail] Failed to load next track page', error);
        } finally {
            if (requestGenRef.current === gen) {
                setIsLoadingMore(false);
            }
        }
    }, [buildOmniCollection, hasMore, isLoadingMore, nextOffset]);

    const handlePlayTrack = useCallback((song: SongResult) => {
        onPlaySong(song, tracksRef.current);
    }, [onPlaySong]);

    const handleLoadMoreClick = useCallback(() => {
        void loadMore();
    }, [loadMore]);

    const handleListResize = useCallback((size: { width: number; height: number }) => {
        const rounded = Math.round(size.width);
        if (rounded > 0) {
            setListWidth(prev => (prev === rounded ? prev : rounded));
        }
    }, []);

    const currentSongKey = currentTrack ? getPlaybackSongKey(currentTrack) : null;
    const coverSrc = collection.coverUrl ? getSizedCoverUrl(collection.coverUrl, HERO_COVER_PX) : '';
    const subtitle = collection.artists?.map(artist => artist.name).filter(Boolean).join(', ')
        || collection.creator?.nickname
        || collection.description
        || '';
    const extraDescription = collection.description && collection.description !== subtitle ? collection.description : '';
    const sourceLabel = collection.type === 'folia_playlist'
        ? t('android.nav.folia')
        : collection.type === 'local_all' || collection.type === 'local_album'
            ? t('android.nav.local')
            : omni.getProviderLabel(effectiveProviderId);
    const sourceMark = collection.type !== 'folia_playlist' && collection.type !== 'local_all' && collection.type !== 'local_album'
        ? omni.getProviderMark(effectiveProviderId)
        : null;
    const countLabel = tracks.length > 0 ? tracks.length : (collection.trackCount ?? 0);
    const unknownArtistLabel = t('player.unknownArtist');
    const refreshLabel = t('android.actions.refresh');
    const showTrackSourceBadges = collection.type === 'folia_playlist';
    const localSourceLabel = t('android.nav.local');
    const unavailableTagLabel = t('status.songUnavailableTag');
    const videoTagLabel = t('status.songVideoTag');

    const surfaceBg = isDaylight
        ? 'bg-[#fafafa] text-zinc-900 border-black/10'
        : 'bg-[#0c0c10] text-[#e4e4e7] border-white/10';
    const subtleText = isDaylight ? 'text-zinc-600' : 'text-zinc-400';
    const rowHover = isDaylight ? 'active:bg-black/8' : 'active:bg-white/10';
    const activeRow = isDaylight ? 'bg-zinc-900/10 text-zinc-950' : 'bg-white/12 text-white';
    const playBtnClass = isDaylight
        ? 'bg-zinc-900 text-white shadow-lg shadow-black/15'
        : 'bg-white text-zinc-950 shadow-lg shadow-black/30';

    const heroNode = useMemo(() => (
        <div className="flex items-end gap-4 pb-5 pt-1">
            <div className="relative h-28 w-28 shrink-0 overflow-hidden rounded-2xl bg-white/5 shadow-xl sm:h-32 sm:w-32">
                {coverSrc ? (
                    <img
                        src={coverSrc}
                        alt={collection.name}
                        className="h-full w-full object-cover"
                        decoding="async"
                    />
                ) : (
                    <div className="flex h-full w-full items-center justify-center opacity-35">
                        <Disc3 size={36} />
                    </div>
                )}
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center gap-1.5">
                    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${isDaylight ? 'border-black/10 bg-black/5 text-zinc-700' : 'border-white/12 bg-white/8 text-zinc-200'}`}>
                        {sourceMark && (
                            <span
                                className="inline-block h-2 w-2 rounded-full"
                                style={{ backgroundColor: sourceMark.color }}
                                aria-hidden="true"
                            />
                        )}
                        <span>{sourceLabel}</span>
                    </span>
                </div>
                <h2 className="line-clamp-2 text-lg font-bold leading-snug sm:text-xl">
                    {collection.name}
                </h2>
                {subtitle && (
                    <p className={`truncate text-xs font-medium sm:text-sm ${subtleText}`}>
                        {subtitle}
                    </p>
                )}
                {extraDescription && (
                    <p className={`line-clamp-2 text-xs leading-relaxed ${subtleText}`}>
                        {extraDescription}
                    </p>
                )}
                <div className="flex flex-wrap items-center gap-3 pt-1">
                    {countLabel > 0 && (
                        <span className={`text-xs sm:text-sm ${subtleText}`}>
                            {t('android.meta.tracksCount', { count: countLabel })}
                        </span>
                    )}
                    <button
                        type="button"
                        disabled={tracks.length === 0}
                        onClick={() => {
                            if (tracksRef.current.length > 0) {
                                onPlaySong(tracksRef.current[0], tracksRef.current);
                            }
                        }}
                        data-testid="android-collection-play-all"
                        className={`android-touch-target inline-flex items-center gap-2 rounded-full px-5 text-sm font-semibold transition-transform active:scale-95 disabled:opacity-40 ${playBtnClass}`}
                    >
                        <Play size={16} fill="currentColor" />
                        <span>{t('android.actions.playAll')}</span>
                    </button>
                </div>
            </div>
        </div>
    ), [collection.name, countLabel, coverSrc, extraDescription, isDaylight, onPlaySong, playBtnClass, sourceLabel, sourceMark, subtitle, subtleText, t, tracks.length]);

    const heroHeight = (listWidth < 400 ? HERO_ROW_HEIGHT_COMPACT : HERO_ROW_HEIGHT_WIDE) + (extraDescription ? 32 : 16);
    const footerHeight = FOOTER_BASE_HEIGHT + (hasMore ? FOOTER_LOAD_MORE_EXTRA : 0);
    const getRowHeight = useCallback((index: number) => {
        if (index === 0) return heroHeight;
        if (index <= tracks.length) return TRACK_ROW_HEIGHT;
        return footerHeight;
    }, [footerHeight, heroHeight, tracks.length]);

    const rowProps = useMemo<DetailListRowProps>(() => ({
        tracks,
        currentSongKey,
        unknownArtistLabel,
        showTrackSourceBadges,
        localSourceLabel,
        unavailableTagLabel,
        videoTagLabel,
        subtleText,
        activeRow,
        rowHover,
        hasMore,
        isLoadingMore,
        refreshLabel,
        heroNode,
        onPlayTrack: handlePlayTrack,
        onLoadMore: handleLoadMoreClick,
    }), [
        activeRow,
        currentSongKey,
        handleLoadMoreClick,
        handlePlayTrack,
        hasMore,
        heroNode,
        isLoadingMore,
        localSourceLabel,
        refreshLabel,
        rowHover,
        showTrackSourceBadges,
        subtleText,
        tracks,
        unavailableTagLabel,
        unknownArtistLabel,
        videoTagLabel,
    ]);

    return (
        <section
            data-testid="android-collection-detail"
            className={`android-detail-pane flex h-full min-h-0 flex-col overflow-hidden ${isSplitPane ? 'border-l' : ''} ${surfaceBg}`}
            style={!isSplitPane ? { paddingTop: 'var(--folia-safe-top)' } : undefined}
        >
            {/* Header bar */}
            <div className="flex shrink-0 items-center justify-between gap-2 px-4 py-2.5">
                <button
                    type="button"
                    onClick={onClose}
                    aria-label={t('android.actions.backToLibrary')}
                    className="android-touch-target inline-flex items-center gap-1.5 rounded-full px-3 text-sm font-medium opacity-85 transition-opacity hover:opacity-100"
                >
                    <ArrowLeft size={20} />
                    {!isSplitPane && <span>{t('android.actions.backToLibrary')}</span>}
                </button>
                <button
                    type="button"
                    onClick={() => { void loadInitial(); }}
                    aria-label={refreshLabel}
                    className="android-touch-target flex items-center justify-center rounded-full opacity-75 transition-opacity hover:opacity-100"
                >
                    <RefreshCw size={19} className={isLoading ? 'animate-spin' : ''} />
                </button>
            </div>

            {/* Hero & track list scroll area */}
            {isLoading || hasError || tracks.length === 0 ? (
                <div className="android-scroll min-h-0 flex-1 overflow-y-auto px-4 pb-36">
                    {heroNode}
                    {isLoading ? (
                        <div className={`flex flex-col items-center justify-center gap-3 py-16 text-sm ${subtleText}`}>
                            <Loader2 size={24} className="animate-spin" />
                            <span>{t('android.meta.loadingTracks')}</span>
                        </div>
                    ) : hasError ? (
                        <div className={`flex flex-col items-center justify-center gap-3 py-16 text-center text-sm ${subtleText}`}>
                            <span>{t('android.meta.loadFailed')}</span>
                            <button
                                type="button"
                                onClick={() => { void loadInitial(); }}
                                className="android-touch-target rounded-full bg-white/10 px-5 text-sm font-medium text-current"
                            >
                                {t('android.actions.retry')}
                            </button>
                        </div>
                    ) : (
                        <div className={`flex flex-col items-center justify-center gap-2 py-16 text-sm ${subtleText}`}>
                            <Music2 size={24} className="opacity-45" />
                            <span>{t('android.empty.tracks')}</span>
                        </div>
                    )}
                </div>
            ) : (
                <div className="min-h-0 flex-1 overflow-hidden">
                    <List
                        className="android-scroll"
                        rowCount={tracks.length + 2}
                        rowHeight={getRowHeight}
                        rowComponent={DetailListRow}
                        rowProps={rowProps}
                        overscanCount={6}
                        defaultHeight={680}
                        onResize={handleListResize}
                        style={{ height: '100%', width: '100%' }}
                    />
                </div>
            )}
        </section>
    );
};

export const AndroidCollectionDetail = React.memo(AndroidCollectionDetailInner);

export default AndroidCollectionDetail;
