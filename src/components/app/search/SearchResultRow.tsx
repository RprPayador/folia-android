import React from 'react';
import type { RowComponentProps } from 'react-window';
import { Disc, NotebookPen, Play, Plus, Star } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { UnifiedSong } from '../../../types';
import type { MediaId } from '../../../types/onlineMusic';
import { formatSongName } from '../../../utils/songNameFormatter';
import { getSizedCoverUrl } from '../../../utils/coverUrl';
import { getSongTag, isSongUnavailable } from '../../../services/onlineMusic/songAvailability';
import { canResolveSongCatalogRef } from '../../../services/onlineMusic/catalogRefs';
import { getProviderSongMetadata } from '../../../services/onlineMusic/songMetadata';

// src/components/app/search/SearchResultRow.tsx

type SearchResultRowProps = {
    track: UnifiedSong;
    index: number;
    style: React.CSSProperties;
    ariaAttributes?: RowComponentProps['ariaAttributes'];
    onPlayTrack: (track: UnifiedSong) => void;
    onAddTrackToQueue: (track: UnifiedSong) => void;
    /** 加入速记簿；不给就没有那颗。 */
    onCollectTrack?: (track: UnifiedSong) => void;
    /** 收藏到歌单（应用的歌单选择器，含「我喜欢」）；这首的来源既不支持歌单也不支持红心时没有那颗。 */
    canSaveTrackToPlaylist?: (track: UnifiedSong) => boolean;
    onSaveTrackToPlaylist?: (track: UnifiedSong) => void;
    onOpenArtist: (track: UnifiedSong, artistName: string, artistId?: MediaId, entityId?: string) => void;
    onOpenAlbum: (track: UnifiedSong, albumName: string, albumId?: MediaId, entityId?: string) => void;
};

/** Formats positive track duration in ms as `m:ss`, or returns null when duration is unknown/zero. */
export const formatSearchTrackDuration = (durationMs: number | null | undefined): string | null => {
    if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) {
        return null;
    }
    const totalSeconds = Math.round(durationMs / 1000);
    if (totalSeconds <= 0) return null;
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
};

const SearchResultRow: React.FC<SearchResultRowProps> = ({
    track,
    index,
    style,
    ariaAttributes,
    onPlayTrack,
    onAddTrackToQueue,
    onCollectTrack,
    canSaveTrackToPlaylist,
    onSaveTrackToPlaylist,
    onOpenArtist,
    onOpenAlbum,
}) => {
    const { t } = useTranslation();
    const isUnavailable = isSongUnavailable(track);
    const tag = getSongTag(track, { unavailable: t('status.songUnavailableTag'), video: t('status.songVideoTag') });
    const metadata = getProviderSongMetadata(track);
    const coverUrl = getSizedCoverUrl(metadata.coverUrl, 120);
    const artists = metadata.artists;
    const album = metadata.album;
    const formattedDuration = formatSearchTrackDuration(metadata.durationMs);
    const canOpenAlbum = Boolean(album?.name && (
        track.isLocal ? album.entityId
            : track.isNavidrome ? track.navidromeData?.albumId
                : canResolveSongCatalogRef(track, 'album', album)
    ));

    return (
        <div style={style} {...ariaAttributes}>
            <div
                className={`search-row ${isUnavailable ? 'is-unavailable' : ''}`}
                style={{ '--search-row-order': index } as React.CSSProperties}
            >
                <span className="search-row-index" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                <button
                    type="button"
                    disabled={isUnavailable}
                    onClick={() => onPlayTrack(track)}
                    className="search-row-cover disabled:cursor-not-allowed"
                    aria-label={t('search.playTrack')}
                >
                    {coverUrl ? (
                        <img src={coverUrl} alt="" loading="lazy" />
                    ) : (
                        <span className="flex h-full w-full items-center justify-center opacity-30">
                            <Disc size={22} />
                        </span>
                    )}
                    {!isUnavailable && (
                        <span className="search-row-play">
                            <Play size={18} fill="currentColor" />
                        </span>
                    )}
                </button>

                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            disabled={isUnavailable}
                            onClick={() => onPlayTrack(track)}
                            className="min-h-6 min-w-6 truncate text-left text-[15px] font-bold leading-6 disabled:cursor-not-allowed"
                            style={{ color: 'var(--text-primary)' }}
                        >
                            {formatSongName(track)}
                        </button>
                        {tag && (
                            <span className="shrink-0 border border-current/20 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wider opacity-60">
                                {tag}
                            </span>
                        )}
                    </div>
                    <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                        <span className="min-w-0 truncate">
                            {artists.map((artist, artistIndex) => {
                                const canOpenArtist = Boolean(
                                    track.isLocal ? artist.entityId
                                        : track.isNavidrome ? track.navidromeData?.artistId
                                            : canResolveSongCatalogRef(track, 'artist', artist)
                                );
                                return (
                                    <React.Fragment key={`${artist.entityId || artist.id}-${artistIndex}`}>
                                        {artistIndex > 0 && ', '}
                                        <button
                                            type="button"
                                            disabled={!canOpenArtist}
                                            onClick={() => onOpenArtist(track, artist.name, artist.id, artist.entityId)}
                                            className="inline-block min-h-6 min-w-6 p-0 text-left align-middle leading-6 enabled:hover:underline disabled:cursor-default"
                                        >
                                            {artist.name}
                                        </button>
                                    </React.Fragment>
                                );
                            })}
                        </span>
                        {album?.name && (
                            <>
                                <span className="shrink-0 opacity-40" aria-hidden="true">/</span>
                                <button
                                    type="button"
                                    disabled={!canOpenAlbum}
                                    onClick={() => onOpenAlbum(track, album.name, album.id, album.entityId)}
                                    className="min-h-6 min-w-6 max-w-[45%] truncate text-left leading-6 enabled:hover:underline disabled:cursor-default"
                                >
                                    {album.name}
                                </button>
                            </>
                        )}
                    </div>
                </div>

                {formattedDuration && (
                    <span className="search-row-duration hidden shrink-0 font-mono text-xs sm:block">
                        {formattedDuration}
                    </span>
                )}
                {/* 行尾的三颗与队列那颗一样，宽屏上悬停或键盘聚焦这一行才出现（search.css 的 .search-row-action）。 */}
                {!isUnavailable && onCollectTrack && (
                    <button
                        type="button"
                        onClick={() => onCollectTrack(track)}
                        className="search-row-action"
                        title={t('scratchpad.collect')}
                        aria-label={t('scratchpad.collect')}
                        data-search-row-action="collect"
                    >
                        <NotebookPen size={16} />
                    </button>
                )}
                {!isUnavailable && onSaveTrackToPlaylist && canSaveTrackToPlaylist?.(track) && (
                    <button
                        type="button"
                        onClick={() => onSaveTrackToPlaylist(track)}
                        className="search-row-action"
                        title={t('playlist.saveToPlaylist')}
                        aria-label={t('playlist.saveToPlaylist')}
                        data-search-row-action="save-to-playlist"
                    >
                        <Star size={16} />
                    </button>
                )}
                {!isUnavailable && (
                    <button
                        type="button"
                        onClick={() => onAddTrackToQueue(track)}
                        className="search-row-action"
                        title={t('navidrome.addToQueue')}
                        aria-label={t('navidrome.addToQueue')}
                        data-search-row-action="add-to-queue"
                    >
                        <Plus size={16} />
                    </button>
                )}
            </div>
        </div>
    );
};

export default React.memo(SearchResultRow);
