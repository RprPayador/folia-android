import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { List, useListRef, type RowComponentProps } from 'react-window';
import { ArrowLeft, Disc3, Loader2, Music2, Play, RefreshCw } from 'lucide-react';
import type { LocalSong, SongResult } from '../../types';
import type { OmniCollection, ProviderCollection } from '../../types/onlineMusic';
import { omni } from '../../services/onlineMusic/omni';
import { useFoliaPlaylistContent, useFoliaPlaylistsStore } from '../../stores/useFoliaPlaylistsStore';
import { buildLocalEntrySong } from '../../services/foliaPlaylist/foliaPlaylistRows';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import { loadImagePixels } from '../../utils/colorExtractor';
import { extractRepresentativeColorsFromPixels } from '../../utils/colorPalette';
import { getSongTag } from '../../services/onlineMusic/songAvailability';
import { getSongArtistLabel, getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import { getPlaybackSongKey, getPlaybackSourceRef } from '../../utils/appPlaybackGuards';
import { useSafeAreaBottomPx } from './androidVirtualLayout';
import { useDialogA11y } from '../shared/useDialogA11y';

// 专辑 / 歌单详情：与海报视图同一种画廊语言——大封面抬头、封面取色的氛围底、发丝线曲目列表、正在播放的高亮。
// 平板横屏是右侧分屏，手机竖屏是整屏；两边只差抬头那一行的返回键带不带文字。

const TRACKS_PAGE_SIZE = 100;
const HERO_COVER_PX = 256;
const TRACK_THUMB_PX = 96;
const TRACK_ROW_HEIGHT = 66;
const HERO_ROW_HEIGHT = 212;
const HERO_ROW_DESCRIPTION_EXTRA = 24;
const FOOTER_BASE_HEIGHT = 144;
const FOOTER_LOAD_MORE_EXTRA = 56;
const FOOTER_LOAD_MORE_ERROR_EXTRA = 88;
const AMBIENT_SAMPLE_PX = 128;
const AMBIENT_CACHE_LIMIT = 64;

interface AndroidCollectionDetailProps {
    collection: ProviderCollection;
    providerId: string;
    localSongs?: readonly LocalSong[];
    currentTrack?: SongResult | null;
    isSplitPane: boolean;
    isInteractive?: boolean;
    onPlaySong: (song: SongResult, playlistCtx?: SongResult[]) => void;
    onClose: () => void;
}

/** Matches a local song against a selected artist name across both online-matched and imported artist lists. */
export const matchesLocalSongArtist = (song: LocalSong, artistName: string): boolean => {
    const target = artistName.trim();
    if (!target) return false;
    const onlineArtists = song.onlineMetadata?.artists ?? [];
    if (onlineArtists.some(artist => artist.name.trim() === target)) {
        return true;
    }
    return song.importedMetadata.artistNames.some(name => name.trim() === target);
};

const formatDuration = (durationMs?: number): string => {
    if (!durationMs || !Number.isFinite(durationMs) || durationMs <= 0) return '';
    const totalSeconds = Math.floor(durationMs / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
};

// 封面取出的第一个代表色，同一张封面只取一次；取不到（没有封面、跨源读不到像素）就是空串，CSS 里回退成没有底色。
const ambientTintCache = new Map<string, string>();

const useCoverAmbientTint = (coverUrl: string | undefined): string => {
    const [tint, setTint] = useState('');
    useEffect(() => {
        const sampleUrl = coverUrl ? getSizedCoverUrl(coverUrl, AMBIENT_SAMPLE_PX) : '';
        if (!sampleUrl) {
            setTint('');
            return undefined;
        }
        const cached = ambientTintCache.get(sampleUrl);
        if (cached !== undefined) {
            setTint(cached);
            return undefined;
        }
        let cancelled = false;
        const remember = (color: string) => {
            if (ambientTintCache.size >= AMBIENT_CACHE_LIMIT) ambientTintCache.clear();
            ambientTintCache.set(sampleUrl, color);
            if (!cancelled) setTint(color);
        };
        void loadImagePixels(sampleUrl, { silent: true })
            .then(pixels => remember(pixels ? extractRepresentativeColorsFromPixels(pixels, 1)[0] ?? '' : ''))
            .catch(() => remember(''));
        return () => { cancelled = true; };
    }, [coverUrl]);
    return tint;
};

interface DetailTrackRowProps {
    song: SongResult;
    index: number;
    isActive: boolean;
    unknownArtistLabel: string;
    sourceBadgeLabel?: string | null;
    statusTagLabel?: string | null;
    onPlay: (song: SongResult) => void;
}

const DetailTrackRow = React.memo(function DetailTrackRow({
    song,
    index,
    isActive,
    unknownArtistLabel,
    sourceBadgeLabel,
    statusTagLabel,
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
            aria-current={isActive ? 'true' : undefined}
            className={`android-track-row${isActive ? ' is-active' : ''}`}
        >
            <span className="android-track-index">{index + 1}</span>
            <div className="android-track-thumb">
                {sizedThumb ? (
                    <img
                        src={sizedThumb}
                        alt=""
                        loading="lazy"
                        decoding="async"
                    />
                ) : (
                    <Music2 size={16} />
                )}
            </div>
            <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                    <span className="android-track-title">
                        {song.name}
                    </span>
                    {sourceBadgeLabel && (
                        <span className="android-track-tag">
                            {sourceBadgeLabel}
                        </span>
                    )}
                    {statusTagLabel && (
                        <span
                            data-testid="android-track-status-tag"
                            className="android-track-tag is-warning"
                        >
                            {statusTagLabel}
                        </span>
                    )}
                </div>
                <div className="android-track-artist">
                    {artistLabel}
                </div>
            </div>
            {durationLabel && (
                <span className="android-track-time">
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
    hasMore: boolean;
    isLoadingMore: boolean;
    loadMoreError: boolean;
    loadMoreLabel: string;
    loadFailedLabel: string;
    retryLabel: string;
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
    hasMore,
    isLoadingMore,
    loadMoreError,
    loadMoreLabel,
    loadFailedLabel,
    retryLabel,
    heroNode,
    onPlayTrack,
    onLoadMore,
}: RowComponentProps<DetailListRowProps>): React.ReactElement | null => {
    if (index === 0) {
        return (
            <div style={style} className="px-[var(--android-gutter,16px)]">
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
            <div style={style} className="px-[var(--android-gutter,16px)]">
                <DetailTrackRow
                    song={song}
                    index={trackIndex}
                    isActive={isActive}
                    unknownArtistLabel={unknownArtistLabel}
                    sourceBadgeLabel={sourceBadgeLabel}
                    statusTagLabel={statusTagLabel}
                    onPlay={onPlayTrack}
                />
            </div>
        );
    }
    return (
        <div style={style} className="px-[var(--android-gutter,16px)]">
            {hasMore && (
                <div className="flex flex-col items-center gap-3 pt-4">
                    {loadMoreError ? (
                        <div
                            role="alert"
                            data-testid="android-collection-load-more-error"
                            className="android-notice android-body-text flex w-full items-center justify-between gap-3"
                        >
                            <span>{loadFailedLabel}</span>
                            <button
                                type="button"
                                disabled={isLoadingMore}
                                data-testid="android-collection-load-more-retry"
                                onClick={onLoadMore}
                                className="android-chrome-button is-primary shrink-0"
                            >
                                {isLoadingMore && <Loader2 size={15} className="animate-spin" />}
                                <span>{retryLabel}</span>
                            </button>
                        </div>
                    ) : (
                        <button
                            type="button"
                            disabled={isLoadingMore}
                            onClick={onLoadMore}
                            className="android-chrome-button is-primary"
                        >
                            {isLoadingMore && <Loader2 size={15} className="animate-spin" />}
                            <span>{loadMoreLabel}</span>
                        </button>
                    )}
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
    isSplitPane,
    isInteractive = true,
    onPlaySong,
    onClose,
}) => {
    const { t } = useTranslation();
    const [remoteTracks, setRemoteTracks] = useState<SongResult[]>([]);
    const [remoteIsLoading, setRemoteIsLoading] = useState(true);
    const [isLoadingMore, setIsLoadingMore] = useState(false);
    const [remoteHasError, setRemoteHasError] = useState(false);
    const [loadMoreError, setLoadMoreError] = useState(false);
    const [hasMore, setHasMore] = useState(false);
    const [nextOffset, setNextOffset] = useState(0);
    const [isStickyTitleVisible, setIsStickyTitleVisible] = useState(false);
    const panelRef = useRef<HTMLElement | null>(null);
    const listRef = useListRef(null);
    const nonListScrollRef = useRef<HTMLDivElement | null>(null);
    const scrollTopRef = useRef(0);
    const requestGenRef = useRef(0);

    useDialogA11y({
        isOpen: !isSplitPane && isInteractive,
        panelRef,
        onClose,
    });

    const effectiveProviderId = collection.providerId || providerId;
    const isFoliaPlaylist = collection.type === 'folia_playlist';
    const isLocalCollection = collection.type === 'local_all'
        || collection.type === 'local_album'
        || collection.type === 'local_artist';
    const localAlbumName = typeof collection.providerData?.localAlbumName === 'string'
        ? collection.providerData.localAlbumName
        : null;
    const localArtistName = typeof collection.providerData?.localArtistName === 'string'
        ? collection.providerData.localArtistName
        : null;

    const foliaPlaylistContent = useFoliaPlaylistContent(isFoliaPlaylist ? String(collection.id) : null);

    const foliaPlaylistTracks = useMemo<SongResult[]>(() => (
        isFoliaPlaylist && foliaPlaylistContent.playlist
            ? foliaPlaylistContent.playlist.entries.map(entry => entry.song)
            : []
    ), [foliaPlaylistContent.playlist, isFoliaPlaylist]);

    const localDerivedTracks = useMemo<SongResult[]>(() => {
        if (!isLocalCollection) return [];
        const matched = collection.type === 'local_album'
            ? (localAlbumName !== null
                ? localSongs.filter(song => (
                    (song.onlineMetadata?.album?.name || song.importedMetadata.albumName || '') === localAlbumName
                ))
                : [])
            : collection.type === 'local_artist'
                ? (localArtistName !== null
                    ? localSongs.filter(song => matchesLocalSongArtist(song, localArtistName))
                    : [])
                : localSongs;
        return matched.map(buildLocalEntrySong);
    }, [collection.type, isLocalCollection, localAlbumName, localArtistName, localSongs]);

    const tracks = isFoliaPlaylist
        ? foliaPlaylistTracks
        : isLocalCollection
            ? localDerivedTracks
            : remoteTracks;
    const isLoading = isFoliaPlaylist
        ? (!foliaPlaylistContent.isLoaded && !foliaPlaylistContent.isFailed)
        : isLocalCollection
            ? false
            : remoteIsLoading;
    const hasError = isFoliaPlaylist
        ? foliaPlaylistContent.isFailed
        : isLocalCollection
            ? false
            : remoteHasError;
    const effectiveHasMore = isFoliaPlaylist || isLocalCollection ? false : hasMore;
    const effectiveIsLoadingMore = isFoliaPlaylist || isLocalCollection ? false : isLoadingMore;
    const effectiveLoadMoreError = isFoliaPlaylist || isLocalCollection ? false : loadMoreError;

    const tracksRef = useRef(tracks);
    tracksRef.current = tracks;

    const buildOmniCollection = useCallback((): OmniCollection => ({
        ...collection,
        providerId: effectiveProviderId,
    }), [collection, effectiveProviderId]);

    const loadInitial = useCallback(async () => {
        const gen = ++requestGenRef.current;
        setIsLoadingMore(false);
        if (isFoliaPlaylist || isLocalCollection) {
            setRemoteIsLoading(false);
            setRemoteHasError(false);
            setLoadMoreError(false);
            setHasMore(false);
            setNextOffset(0);
            return;
        }
        scrollTopRef.current = 0;
        setRemoteIsLoading(true);
        setRemoteHasError(false);
        setLoadMoreError(false);
        setRemoteTracks([]);
        setHasMore(false);
        setNextOffset(0);
        try {
            if (collection.type === 'daily_recommendations') {
                const dailySongs = await omni.getProviderDailySongs(effectiveProviderId);
                if (requestGenRef.current !== gen) return;
                setRemoteTracks(dailySongs);
                setHasMore(false);
                setNextOffset(dailySongs.length);
            } else if (collection.type === 'artist') {
                const page = await omni.getArtistSongs(buildOmniCollection(), { limit: TRACKS_PAGE_SIZE, offset: 0 });
                if (requestGenRef.current !== gen) return;
                setRemoteTracks(page.items);
                setHasMore(page.hasMore);
                setNextOffset(page.nextOffset);
            } else {
                const page = await omni.getCollectionTracks(buildOmniCollection(), { limit: TRACKS_PAGE_SIZE, offset: 0 });
                if (requestGenRef.current !== gen) return;
                setRemoteTracks(page.items);
                setHasMore(page.hasMore);
                setNextOffset(page.nextOffset);
            }
        } catch (error) {
            console.warn('[AndroidCollectionDetail] Failed to load collection tracks', error);
            if (requestGenRef.current === gen) {
                setRemoteHasError(true);
            }
        } finally {
            if (requestGenRef.current === gen) {
                setRemoteIsLoading(false);
            }
        }
    }, [buildOmniCollection, collection.type, effectiveProviderId, isFoliaPlaylist, isLocalCollection]);

    const collectionKey = `${collection.type}:${effectiveProviderId}:${collection.id}:${localAlbumName}:${localArtistName}`;

    useLayoutEffect(() => {
        scrollTopRef.current = 0;
        const listEl = listRef.current?.element;
        if (listEl) {
            listEl.scrollTop = 0;
        }
        if (nonListScrollRef.current) {
            nonListScrollRef.current.scrollTop = 0;
        }
        setIsStickyTitleVisible(false);
        setMeasuredHero(prev => (prev && prev.key === collectionKey ? prev : null));
    }, [collectionKey, listRef]);

    useEffect(() => {
        void loadInitial();
    }, [loadInitial]);

    const handleRefresh = useCallback(() => {
        if (isFoliaPlaylist) {
            void useFoliaPlaylistsStore.getState().refresh();
            return;
        }
        if (isLocalCollection) return;
        void loadInitial();
    }, [isFoliaPlaylist, isLocalCollection, loadInitial]);

    const loadMore = useCallback(async () => {
        if (isFoliaPlaylist || isLocalCollection || isLoadingMore || !hasMore) return;
        const gen = requestGenRef.current;
        setIsLoadingMore(true);
        setLoadMoreError(false);
        try {
            const page = collection.type === 'artist'
                ? await omni.getArtistSongs(buildOmniCollection(), { limit: TRACKS_PAGE_SIZE, offset: nextOffset })
                : await omni.getCollectionTracks(buildOmniCollection(), { limit: TRACKS_PAGE_SIZE, offset: nextOffset });
            if (requestGenRef.current !== gen) return;
            setRemoteTracks(prev => [...prev, ...page.items]);
            setHasMore(page.hasMore);
            setNextOffset(page.nextOffset);
        } catch (error) {
            console.warn('[AndroidCollectionDetail] Failed to load next track page', error);
            if (requestGenRef.current === gen) {
                setLoadMoreError(true);
            }
        } finally {
            if (requestGenRef.current === gen) {
                setIsLoadingMore(false);
            }
        }
    }, [buildOmniCollection, collection.type, hasMore, isFoliaPlaylist, isLoadingMore, isLocalCollection, nextOffset]);

    const handlePlayTrack = useCallback((song: SongResult) => {
        onPlaySong(song, tracksRef.current);
    }, [onPlaySong]);

    const handleLoadMoreClick = useCallback(() => {
        void loadMore();
    }, [loadMore]);

    const currentSongKey = currentTrack ? getPlaybackSongKey(currentTrack) : null;
    const coverSrc = collection.coverUrl ? getSizedCoverUrl(collection.coverUrl, HERO_COVER_PX) : '';
    const ambientTint = useCoverAmbientTint(collection.coverUrl);
    const subtitle = collection.artists?.map(artist => artist.name).filter(Boolean).join(', ')
        || collection.creator?.nickname
        || collection.description
        || '';
    const extraDescription = collection.description && collection.description !== subtitle ? collection.description : '';
    const sourceLabel = isFoliaPlaylist
        ? t('android.nav.folia')
        : isLocalCollection
            ? t('android.nav.local')
            : omni.getProviderLabel(effectiveProviderId);
    const sourceMark = !isFoliaPlaylist && !isLocalCollection
        ? omni.getProviderMark(effectiveProviderId)
        : null;
    const countLabel = tracks.length > 0 ? tracks.length : (collection.trackCount ?? 0);
    const unknownArtistLabel = t('player.unknownArtist');
    const refreshLabel = t('android.actions.refresh');
    const loadMoreLabel = t('android.streaming.loadMore');
    const loadFailedLabel = t('android.meta.loadFailed');
    const retryLabel = t('android.actions.retry');
    const showTrackSourceBadges = collection.type === 'folia_playlist';
    const localSourceLabel = t('android.nav.local');
    const unavailableTagLabel = t('status.songUnavailableTag');
    const videoTagLabel = t('status.songVideoTag');

    const [heroEl, setHeroEl] = useState<HTMLDivElement | null>(null);
    const [measuredHero, setMeasuredHero] = useState<{ key: string; height: number } | null>(null);
    const safeBottomPx = useSafeAreaBottomPx();

    const heroNode = useMemo(() => (
        <div ref={setHeroEl} className="android-detail-hero">
            <div className="android-detail-cover">
                {coverSrc ? (
                    <img
                        src={coverSrc}
                        alt={collection.name}
                        decoding="async"
                    />
                ) : (
                    <Disc3 size={40} />
                )}
            </div>
            <div className="min-w-0 flex-1">
                <div className="android-eyebrow flex items-center gap-2">
                    {sourceMark && (
                        <i
                            className="android-gallery-dot"
                            style={{ backgroundColor: sourceMark.color }}
                            aria-hidden="true"
                        />
                    )}
                    <span className="truncate">{sourceLabel}</span>
                </div>
                <h2 className="android-detail-title">
                    {collection.name}
                </h2>
                {(subtitle || extraDescription) && (
                    <div className="android-detail-meta">
                        {subtitle && <p>{subtitle}</p>}
                        {extraDescription && <p>{extraDescription}</p>}
                    </div>
                )}
                <div className="android-detail-facts">
                    {countLabel > 0 && (
                        <span>{t('android.meta.tracksCount', { count: countLabel })}</span>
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
                        className="android-chrome-button is-primary"
                    >
                        <Play size={16} fill="currentColor" />
                        <span>{t('android.actions.playAll')}</span>
                    </button>
                </div>
            </div>
        </div>
    ), [collection.name, countLabel, coverSrc, extraDescription, onPlaySong, sourceLabel, sourceMark, subtitle, t, tracks.length]);

    useLayoutEffect(() => {
        if (!heroEl) return undefined;
        const measure = () => {
            const rect = heroEl.getBoundingClientRect();
            const style = typeof getComputedStyle === 'function' ? getComputedStyle(heroEl) : null;
            const marginTop = style ? parseFloat(style.marginTop) || 0 : 0;
            const marginBottom = style ? parseFloat(style.marginBottom) || 0 : 0;
            const total = Math.ceil(rect.height + marginTop + marginBottom);
            if (total <= 0) return;
            setMeasuredHero(prev => (
                prev !== null && prev.key === collectionKey && Math.abs(prev.height - total) <= 1
                    ? prev
                    : { key: collectionKey, height: total }
            ));
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return undefined;
        const observer = new ResizeObserver(measure);
        observer.observe(heroEl);
        return () => observer.disconnect();
    }, [collectionKey, collection.name, extraDescription, heroEl, subtitle, tracks.length]);

    const activeMeasuredHeroHeight = measuredHero?.key === collectionKey ? measuredHero.height : null;
    const fallbackHeroHeight = HERO_ROW_HEIGHT + (extraDescription ? HERO_ROW_DESCRIPTION_EXTRA : 0);
    const heroHeight = activeMeasuredHeroHeight ?? fallbackHeroHeight;
    const stickyTitleThreshold = Math.max(96, heroHeight - 72);
    const footerHeight = FOOTER_BASE_HEIGHT
        + (effectiveHasMore ? (effectiveLoadMoreError ? FOOTER_LOAD_MORE_ERROR_EXTRA : FOOTER_LOAD_MORE_EXTRA) : 0)
        + (Number.isFinite(safeBottomPx) && safeBottomPx > 0 ? Math.ceil(safeBottomPx) : 0);
    const handleDetailScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
        const nextScrollTop = event.currentTarget.scrollTop;
        scrollTopRef.current = nextScrollTop;
        const shouldShow = nextScrollTop >= stickyTitleThreshold;
        setIsStickyTitleVisible(prev => (prev === shouldShow ? prev : shouldShow));
    }, [stickyTitleThreshold]);

    // Preserve virtualized list scroll offset and sticky-title state if switching between split pane and fullscreen causes a layout reflow.
    useLayoutEffect(() => {
        const listEl = listRef.current?.element;
        const savedScrollTop = scrollTopRef.current;
        if (!listEl || savedScrollTop <= 0) return;
        if (listEl.scrollTop === 0) {
            listEl.scrollTop = savedScrollTop;
        }
        const effectiveScrollTop = listEl.scrollTop > 0 ? listEl.scrollTop : savedScrollTop;
        const shouldShow = effectiveScrollTop >= stickyTitleThreshold;
        setIsStickyTitleVisible(prev => (prev === shouldShow ? prev : shouldShow));
    }, [isSplitPane, listRef, stickyTitleThreshold]);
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
        hasMore: effectiveHasMore,
        isLoadingMore: effectiveIsLoadingMore,
        loadMoreError: effectiveLoadMoreError,
        loadMoreLabel,
        loadFailedLabel,
        retryLabel,
        heroNode,
        onPlayTrack: handlePlayTrack,
        onLoadMore: handleLoadMoreClick,
    }), [
        currentSongKey,
        effectiveHasMore,
        effectiveIsLoadingMore,
        effectiveLoadMoreError,
        handleLoadMoreClick,
        handlePlayTrack,
        heroNode,
        loadFailedLabel,
        loadMoreLabel,
        localSourceLabel,
        retryLabel,
        showTrackSourceBadges,
        tracks,
        unavailableTagLabel,
        unknownArtistLabel,
        videoTagLabel,
    ]);

    return (
        <section
            ref={panelRef}
            data-testid="android-collection-detail"
            role={isSplitPane ? undefined : 'dialog'}
            aria-modal={isSplitPane ? undefined : true}
            aria-label={isSplitPane ? undefined : (collection.name || t('android.actions.backToLibrary'))}
            tabIndex={isSplitPane ? undefined : -1}
            className={`android-detail relative flex h-full min-h-0 flex-col overflow-hidden${isSplitPane ? ' is-split' : ''}`}
            style={{
                paddingTop: 'var(--folia-safe-top)',
                paddingLeft: isSplitPane ? undefined : 'var(--folia-safe-left)',
                paddingRight: 'var(--folia-safe-right)',
                ...(ambientTint ? { '--android-detail-tint': ambientTint } as React.CSSProperties : null),
            }}
        >
            {ambientTint && <div className="android-detail-ambient" aria-hidden="true" />}

            {/* 抬头一行：返回 + 滚动吸顶标题 + 刷新 */}
            <div
                data-testid="android-collection-detail-header"
                className={`android-detail-header relative grid shrink-0 grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-2 px-[var(--android-gutter,16px)] py-2${isStickyTitleVisible ? ' is-scrolled' : ''}`}
            >
                <button
                    type="button"
                    onClick={onClose}
                    data-testid="android-collection-detail-back"
                    aria-label={t('android.actions.backToLibrary')}
                    title={t('android.actions.backToLibrary')}
                    className="android-chrome-button is-icon shrink-0"
                >
                    <ArrowLeft size={20} />
                </button>
                <div
                    data-testid="android-collection-sticky-title"
                    aria-hidden={!isStickyTitleVisible}
                    className={`min-w-0 truncate text-center text-sm font-bold tracking-tight transition-opacity duration-200 ${
                        isStickyTitleVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
                    }`}
                >
                    {collection.name}
                </div>
                {!isLocalCollection ? (
                    <button
                        type="button"
                        onClick={handleRefresh}
                        aria-label={refreshLabel}
                        title={refreshLabel}
                        className="android-chrome-button is-icon shrink-0 justify-self-end"
                    >
                        <RefreshCw size={19} className={isLoading ? 'animate-spin' : ''} />
                    </button>
                ) : (
                    <span className="h-11 w-11 shrink-0" aria-hidden="true" />
                )}
            </div>

            {/* 抬头 + 曲目列表 */}
            {isLoading || hasError || tracks.length === 0 ? (
                <div
                    ref={nonListScrollRef}
                    data-testid="android-collection-nonlist-scroll"
                    onScroll={handleDetailScroll}
                    className="android-scroll relative min-h-0 flex-1 overflow-y-auto px-[var(--android-gutter,16px)]"
                    style={{ paddingBottom: 'calc(var(--folia-safe-bottom) + 144px)' }}
                >
                    {heroNode}
                    <div
                        className="android-notice android-body-text"
                        role={!isLoading && hasError ? 'alert' : 'status'}
                        aria-live={!isLoading && hasError ? undefined : 'polite'}
                    >
                        {isLoading ? (
                            <div className="flex items-center gap-3">
                                <Loader2 size={20} className="animate-spin" />
                                <span>{t('android.meta.loadingTracks')}</span>
                            </div>
                        ) : hasError ? (
                            <>
                                <div className="android-notice-title">{t('android.meta.loadFailed')}</div>
                                <div className="android-notice-actions">
                                    <button
                                        type="button"
                                        onClick={handleRefresh}
                                        className="android-chrome-button is-primary"
                                    >
                                        {t('android.actions.retry')}
                                    </button>
                                </div>
                            </>
                        ) : (
                            <div className="flex items-center gap-3">
                                <Music2 size={20} />
                                <span>{t('android.empty.tracks')}</span>
                            </div>
                        )}
                    </div>
                </div>
            ) : (
                <div className="relative min-h-0 flex-1 overflow-hidden">
                    <List
                        listRef={listRef}
                        className="android-scroll"
                        rowCount={tracks.length + 2}
                        rowHeight={getRowHeight}
                        rowComponent={DetailListRow}
                        rowProps={rowProps}
                        overscanCount={6}
                        defaultHeight={680}
                        onScroll={handleDetailScroll}
                        style={{ height: '100%', width: '100%' }}
                    />
                </div>
            )}
        </section>
    );
};

export const AndroidCollectionDetail = React.memo(AndroidCollectionDetailInner);

export default AndroidCollectionDetail;
