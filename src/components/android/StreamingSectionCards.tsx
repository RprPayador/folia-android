import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    ChevronDown,
    ChevronRight,
    Disc3,
    Loader2,
    Music2,
    RefreshCw,
} from 'lucide-react';
import type { SongResult } from '../../types';
import type { OnlineProviderId, ProviderCollection } from '../../types/onlineMusic';
import { getSongArtistLabel, getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import { getPlaybackSongKey } from '../../utils/appPlaybackGuards';
import { AndroidGalleryCard } from './AndroidGalleryCard';
import { retryMusicFeed } from './useBandcampMusicFeed';
import type { StreamingCardItem, StreamingSectionBlock, StreamingSongItem } from './useAndroidStreamingFeeds';
import {
    chunkItemsIntoRows,
    useElementContentWidth,
    useMeasuredGalleryRowStride,
    useWindowedRange,
} from './androidVirtualLayout';
import {
    formatFeedDuration,
    formatProviderAccordionHeading,
    isBandcampMusicFeedSection,
    isManualPaginationSection,
    isMusicSubsection,
    resolveSectionDisplayCount,
    resolveStreamingProviderAvatarSrc,
    resolveTypeBadgeLabel,
    TRACK_ROW_HEIGHT_PX,
    type StreamingProviderAccordionGroup,
} from './streamingSectionModels';

// Presentational card, track-row, windowed-grid, pagination-footer, and accordion-header sub-components for AndroidStreamingSectionList.

const DISC_FALLBACK_ICON = <Disc3 size={34} />;

interface StreamingCardProps {
    item: StreamingCardItem;
    isSelected: boolean;
    showSourceBadge: boolean;
    onSelect: (collection: ProviderCollection) => void;
    className?: string;
}

export const AndroidStreamingCard = React.memo(function AndroidStreamingCard({
    item,
    isSelected,
    showSourceBadge,
    onSelect,
    className = '',
}: StreamingCardProps) {
    const { t } = useTranslation();
    const { collection, providerLabel, providerMark, subtitle, groupTag } = item;
    const tracksCountLabel = collection.trackCount !== undefined && collection.trackCount > 0
        ? t('android.meta.tracksCount', { count: collection.trackCount })
        : '';
    const typeLabel = resolveTypeBadgeLabel(groupTag, t);
    const artistLine = collection.artists?.map(artist => artist.name).filter(Boolean).join(', ') || '';
    const secondaryLine = subtitle && subtitle !== artistLine ? subtitle : artistLine;
    // 眉题：来源在前、类型在后（都是短词）；同一分区里来源已经写在标题上时，眉题只留类型。
    const eyebrowLabel = [showSourceBadge ? providerLabel : '', typeLabel ?? ''].filter(Boolean).join(' · ');
    const handleSelect = useCallback(() => {
        onSelect(collection);
    }, [collection, onSelect]);

    return (
        <AndroidGalleryCard
            testId="android-collection-card"
            className={className}
            title={collection.name}
            {...(collection.coverUrl ? { coverUrl: collection.coverUrl } : {})}
            eyebrowColor={providerMark.color}
            {...(eyebrowLabel ? { eyebrowLabel } : {})}
            {...(tracksCountLabel ? { countLabel: tracksCountLabel } : {})}
            {...(secondaryLine ? { subtitle: secondaryLine } : {})}
            isSelected={isSelected}
            fallbackIcon={DISC_FALLBACK_ICON}
            dataSourceId={item.providerId}
            dataCollectionGroup={groupTag ?? 'album'}
            onSelect={handleSelect}
        />
    );
});

interface SectionPaginationFooterProps {
    section: StreamingSectionBlock;
    scrollRootRef: React.RefObject<HTMLDivElement | null>;
    onLoadMoreSection: (section: StreamingSectionBlock) => void;
}

/** Auto-loads the next page when scrolled near the bottom and provides a manual button (strictly manual for Music Feed and explore sections). */
export const SectionPaginationFooter: React.FC<SectionPaginationFooterProps> = ({
    section,
    scrollRootRef,
    onLoadMoreSection,
}) => {
    const { t } = useTranslation();
    const sentinelRef = useRef<HTMLDivElement | null>(null);
    const isManualOnly = isManualPaginationSection(section);
    const hasMore = Boolean(section.hasMore || section.moreCursor) && !section.moreError;
    const displayTotal = resolveSectionDisplayCount(section);
    const loadedCount = section.items.length;

    useEffect(() => {
        if (isManualOnly || !hasMore || section.isLoadingMore || section.isLoading) return;
        const sentinel = sentinelRef.current;
        if (!sentinel || typeof IntersectionObserver === 'undefined') return;
        const observer = new IntersectionObserver(
            entries => {
                if (entries.some(entry => entry.isIntersecting)) {
                    onLoadMoreSection(section);
                }
            },
            {
                root: scrollRootRef.current ?? null,
                rootMargin: '260px 0px',
                threshold: 0.01,
            },
        );
        observer.observe(sentinel);
        return () => observer.disconnect();
    }, [hasMore, isManualOnly, onLoadMoreSection, scrollRootRef, section]);

    if (!hasMore) {
        if (section.moreError) {
            return (
                <div role="alert" className="android-notice android-body-text flex items-center justify-between gap-3">
                    <span>{t('android.meta.loadFailed')}</span>
                    <button
                        type="button"
                        data-testid="android-feed-more-retry-btn"
                        onClick={() => {
                            if (isBandcampMusicFeedSection(section)) {
                                void retryMusicFeed();
                            } else {
                                onLoadMoreSection(section);
                            }
                        }}
                        className="android-chrome-button"
                    >
                        <RefreshCw size={14} />
                        <span>{t('android.actions.retry')}</span>
                    </button>
                </div>
            );
        }
        if (section.reachedEnd && !section.error) {
            const endMessageKey = isBandcampMusicFeedSection(section)
                ? 'android.streaming.batch.end'
                : 'android.streaming.exploreEnd';
            return (
                <div className="flex flex-col items-center pt-5 pb-1">
                    <div role="status" className="android-body-text">{t(endMessageKey)}</div>
                </div>
            );
        }
        return null;
    }

    const buttonLabel = displayTotal > loadedCount
        ? t('android.streaming.loadMoreProgress', { loaded: loadedCount, total: displayTotal })
        : t('android.streaming.loadMore');

    return (
        /* 主人已定稿 2A，禁止改版：通栏细线文字收口行 */
        <div className="w-full pt-3 pb-1">
            {!isManualOnly && <div ref={sentinelRef} aria-hidden="true" className="h-1 w-full" />}
            <button
                type="button"
                data-testid="android-load-more-btn"
                data-section-id={section.id}
                disabled={section.isLoadingMore}
                onClick={() => onLoadMoreSection(section)}
                className="android-load-more-rule tabular-nums"
            >
                <span className="android-load-more-rule-label">
                    {section.isLoadingMore && <Loader2 size={14} className="animate-spin" />}
                    <span>{buttonLabel}</span>
                </span>
            </button>
        </div>
    );
};

interface FeedTrackRowProps {
    item: StreamingSongItem;
    index: number;
    isActive: boolean;
    onPlay: (song: SongResult) => void;
}

/** One song of a feed section: thumbnail, title, artist/subtitle, duration, and the playing highlight. */
export const FeedTrackRow = React.memo(function FeedTrackRow({
    item,
    index,
    isActive,
    onPlay,
}: FeedTrackRowProps) {
    const { t } = useTranslation();
    const { song, subtitle } = item;
    const thumbUrl = getSongCoverUrl(song);
    const sizedThumb = thumbUrl ? getSizedCoverUrl(thumbUrl, 96) : '';
    const artistLabel = getSongArtistLabel(song) || t('player.unknownArtist');
    // The provider's own subtitle often already names the poster/artist (SoundCloud's "X posted"):
    // keep it alone then, and only prepend the artist when the subtitle does not mention it.
    const secondaryLine = subtitle
        ? (subtitle === artistLabel || subtitle.includes(artistLabel) ? subtitle : `${artistLabel} · ${subtitle}`)
        : artistLabel;
    const durationLabel = formatFeedDuration(song.durationMs);
    const handleClick = useCallback(() => {
        onPlay(song);
    }, [onPlay, song]);

    return (
        <button
            type="button"
            onClick={handleClick}
            data-testid="android-feed-track-row"
            data-song-id={String(song.id)}
            aria-current={isActive ? 'true' : undefined}
            className={`android-track-row${isActive ? ' is-active' : ''}`}
        >
            <span className="android-track-index">{index + 1}</span>
            <div className="android-track-thumb">
                {sizedThumb ? (
                    <img src={sizedThumb} alt="" loading="lazy" decoding="async" />
                ) : (
                    <Music2 size={16} />
                )}
            </div>
            <div className="min-w-0 flex-1">
                <div className="android-track-title">{song.name}</div>
                <div className="android-track-artist">{secondaryLine}</div>
            </div>
            {durationLabel && <span className="android-track-time">{durationLabel}</span>}
        </button>
    );
});

interface FeedSongListProps {
    section: StreamingSectionBlock;
    currentTrack?: SongResult | null;
    onPlaySong?: (song: SongResult, queue?: SongResult[]) => void;
    scrollRootRef: React.RefObject<HTMLDivElement | null>;
    onLoadMoreSection: (section: StreamingSectionBlock) => void;
    layoutSignal: string;
}

/**
 * Renders a feed section's songs as a windowed compact track list. Tapping song i starts the whole loaded feed
 * as a queue at that song; the pagination footer keeps loading further pages through the section cursor.
 */
export const FeedSongList: React.FC<FeedSongListProps> = ({
    section,
    currentTrack,
    onPlaySong,
    scrollRootRef,
    onLoadMoreSection,
    layoutSignal,
}) => {
    const songs = useMemo(() => section.songs ?? [], [section.songs]);
    const listRef = useRef<HTMLDivElement | null>(null);
    const queue = useMemo<SongResult[]>(() => songs.map(item => item.song), [songs]);
    const queueRef = useRef<SongResult[]>(queue);
    queueRef.current = queue;
    const handlePlay = useCallback((song: SongResult) => {
        onPlaySong?.(song, queueRef.current);
    }, [onPlaySong]);
    const currentKey = currentTrack ? getPlaybackSongKey(currentTrack) : null;
    const { startRow, endRow } = useWindowedRange(
        listRef,
        scrollRootRef,
        songs.length,
        TRACK_ROW_HEIGHT_PX,
        layoutSignal,
    );
    const totalHeight = songs.length * TRACK_ROW_HEIGHT_PX;
    const visibleSongs: React.ReactNode[] = [];
    for (let index = startRow; index <= endRow && index < songs.length; index += 1) {
        const item = songs[index];
        visibleSongs.push(
            <div
                key={`${item.song.id}:${index}`}
                style={{
                    position: 'absolute',
                    top: index * TRACK_ROW_HEIGHT_PX,
                    left: 0,
                    right: 0,
                    height: TRACK_ROW_HEIGHT_PX,
                }}
            >
                <FeedTrackRow
                    item={item}
                    index={index}
                    isActive={currentKey !== null && getPlaybackSongKey(item.song) === currentKey}
                    onPlay={handlePlay}
                />
            </div>,
        );
    }

    return (
        <>
            <div
                ref={listRef}
                data-testid={`android-feed-track-list-${section.id}`}
                className="android-feed-track-list"
                style={{ position: 'relative', height: totalHeight, width: '100%' }}
            >
                {visibleSongs}
            </div>
            <SectionPaginationFooter
                section={section}
                scrollRootRef={scrollRootRef}
                onLoadMoreSection={onLoadMoreSection}
            />
        </>
    );
};

interface WindowedSectionGridProps {
    items: readonly StreamingCardItem[];
    gridColumns: number;
    fallbackWidth: number;
    showSourceBadge: boolean;
    selectedCollection: ProviderCollection | null;
    onSelectCollection: (collection: ProviderCollection) => void;
    scrollRootRef: React.RefObject<HTMLDivElement | null>;
    layoutSignal: string;
}

/** Virtualized multi-column card grid inside an ancestor scroll container (preserves native sticky headers). */
export const WindowedSectionGrid: React.FC<WindowedSectionGridProps> = ({
    items,
    gridColumns,
    fallbackWidth,
    showSourceBadge,
    selectedCollection,
    onSelectCollection,
    scrollRootRef,
    layoutSignal,
}) => {
    const gridRef = useRef<HTMLDivElement | null>(null);
    const [gridEl, setGridEl] = useState<HTMLDivElement | null>(null);
    const setGridNode = useCallback((node: HTMLDivElement | null) => {
        gridRef.current = node;
        setGridEl(node);
    }, []);
    const rows = useMemo(() => chunkItemsIntoRows(items, gridColumns), [gridColumns, items]);
    const measuredGridWidth = useElementContentWidth(gridEl, fallbackWidth);
    const [visibleRangeKey, setVisibleRangeKey] = useState('0:-1');
    const { rowStride: rowHeight, rowGap } = useMeasuredGalleryRowStride(
        gridEl,
        measuredGridWidth,
        gridColumns,
        `${layoutSignal}:${visibleRangeKey}`,
    );
    const { startRow, endRow } = useWindowedRange(
        gridRef,
        scrollRootRef,
        rows.length,
        rowHeight,
        layoutSignal,
    );
    const nextRangeKey = `${startRow}:${endRow}`;
    useLayoutEffect(() => {
        setVisibleRangeKey(prev => (prev === nextRangeKey ? prev : nextRangeKey));
    }, [nextRangeKey]);

    const totalHeight = rows.length > 0 ? Math.max(0, Math.ceil(rows.length * rowHeight - rowGap)) : 0;
    const visibleRowNodes: React.ReactNode[] = [];
    for (let rowIdx = startRow; rowIdx <= endRow && rowIdx < rows.length; rowIdx += 1) {
        const rowItems = rows[rowIdx];
        const startIndex = rowIdx * gridColumns;
        visibleRowNodes.push(
            <div
                key={rowIdx}
                className="android-gallery-grid"
                style={{
                    position: 'absolute',
                    top: rowIdx * rowHeight,
                    left: 0,
                    right: 0,
                    gridTemplateColumns: `repeat(${gridColumns}, minmax(0, 1fr))`,
                }}
            >
                {rowItems.map((item, colIdx) => {
                    const isSelected = selectedCollection !== null
                        && selectedCollection.id === item.collection.id
                        && selectedCollection.type === item.collection.type
                        && selectedCollection.providerId === item.providerId;
                    return (
                        <AndroidStreamingCard
                            key={`${item.providerId}:${item.collection.type}:${item.collection.id}:${startIndex + colIdx}`}
                            item={item}
                            isSelected={isSelected}
                            showSourceBadge={showSourceBadge}
                            onSelect={onSelectCollection}
                        />
                    );
                })}
            </div>,
        );
    }

    return (
        <div ref={setGridNode} style={{ position: 'relative', height: totalHeight, width: '100%' }}>
            {visibleRowNodes}
        </div>
    );
};

interface StreamingProviderBadgeProps {
    providerId: OnlineProviderId;
    providerMark: StreamingSectionBlock['providerMark'];
    avatarUrl?: string;
    size?: 'sm' | 'md';
}

/** Renders the signed-in user's avatar with a subtle platform corner dot, falling back to the platform letter square. */
export const StreamingProviderBadge: React.FC<StreamingProviderBadgeProps> = ({
    providerId,
    providerMark,
    avatarUrl,
    size = 'md',
}) => {
    const [failedSrc, setFailedSrc] = useState<string | null>(null);
    const resolvedSrc = resolveStreamingProviderAvatarSrc(avatarUrl);
    const showAvatar = Boolean(resolvedSrc) && failedSrc !== resolvedSrc;

    if (showAvatar) {
        return (
            <span
                data-testid={`android-header-avatar-${providerId}`}
                data-avatar-kind="image"
                className={`android-provider-badge${size === 'sm' ? ' is-small' : ''}`}
                aria-hidden="true"
            >
                <img src={resolvedSrc} alt="" decoding="async" onError={() => setFailedSrc(resolvedSrc)} />
                <i className="android-provider-dot" style={{ backgroundColor: providerMark.color }} />
            </span>
        );
    }

    return (
        <span
            data-testid={`android-header-avatar-${providerId}`}
            data-avatar-kind="fallback"
            className={`android-provider-badge is-letter${size === 'sm' ? ' is-small' : ''}`}
            style={{ backgroundColor: providerMark.color }}
            aria-hidden="true"
        >
            {providerMark.letter}
        </span>
    );
};

interface AccordionHeaderBarProps {
    group: StreamingProviderAccordionGroup;
    expanded: boolean;
    onToggle: (providerId: OnlineProviderId) => void;
}

/** 平台级手风琴栏：头像 + 平台名 + 大号数量 + 展开记号；展开的那一条是 8% 的柔和色块，其余只有发丝线。 */
export const AccordionHeaderBar: React.FC<AccordionHeaderBarProps> = ({
    group,
    expanded,
    onToggle,
}) => {
    const heading = formatProviderAccordionHeading(group);
    const headerRef = useRef<HTMLButtonElement>(null);
    const hasSubsections = group.sections.some(isMusicSubsection);

    useLayoutEffect(() => {
        const header = headerRef.current;
        const container = header?.parentElement;
        if (!header || !container || !expanded || !hasSubsections) return;
        const updateOffset = () => container.style.setProperty('--android-provider-height', `${header.getBoundingClientRect().height}px`);
        updateOffset();
        const observer = new ResizeObserver(updateOffset);
        observer.observe(header);
        return () => observer.disconnect();
    }, [expanded, hasSubsections]);

    return (
        <button
            ref={headerRef}
            type="button"
            data-testid={`android-accordion-header-${group.providerId}`}
            data-provider-id={group.providerId}
            data-section-count={group.sections.length}
            data-expanded={expanded ? 'true' : 'false'}
            aria-expanded={expanded}
            onClick={() => onToggle(group.providerId)}
            className={`android-accordion-bar${expanded ? ' is-expanded' : ''}`}
        >
            <StreamingProviderBadge
                providerId={group.providerId}
                providerMark={group.providerMark}
                avatarUrl={group.providerAvatarUrl}
            />
            <span className="android-accordion-heading">{heading}</span>
            {!hasSubsections && !group.needsSignIn && group.totalCount > 0 && (
                <span data-testid="android-section-count" className="android-accordion-count">
                    {group.totalCount}
                </span>
            )}
            <span className="flex shrink-0 items-center opacity-75" aria-hidden="true">
                {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            </span>
        </button>
    );
};
