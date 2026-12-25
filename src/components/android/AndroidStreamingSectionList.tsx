import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { List, type RowComponentProps } from 'react-window';
import {
    ArrowLeft,
    ChevronDown,
    ChevronRight,
    Disc3,
    Globe,
    KeyRound,
    Loader2,
    LogIn,
    Music2,
    ListVideo,
    QrCode,
    RefreshCw,
} from 'lucide-react';
import type { SongResult } from '../../types';
import type { OnlineProviderId, ProviderCollection } from '../../types/onlineMusic';
import { omni } from '../../services/onlineMusic/omni';
import { getSongArtistLabel, getSongCoverUrl } from '../../services/onlineMusic/songMetadata';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import { getPlaybackSongKey } from '../../utils/appPlaybackGuards';
import { AndroidGalleryCard } from './AndroidGalleryCard';
import type { AndroidStreamingMultiSourceLayout } from './androidUiStore';
import { playBandcampFeedQueue } from './bandcampFeedQueue';
import { currentMusicFeedOwner, DISCOVER_SECTION, loadMoreMusicFeed, MUSIC_FEED_SECTION, refreshMusicFeed, retryMusicFeed } from './useBandcampMusicFeed';
import type { StreamingCardItem, StreamingSectionBlock, StreamingSongItem } from './useAndroidStreamingFeeds';
import {
    chunkItemsIntoRows,
    computeGalleryGridGutter,
    computeGalleryGridRowHeight,
    computeStreamingBottomPaddingPx,
    useElementContentWidth,
    useMeasuredGalleryRowStride,
    useSafeAreaBottomPx,
    useWindowedRange,
} from './androidVirtualLayout';

// Multi-source Streaming section renderer supporting Scheme 1 (unified-scroll accordion), Scheme 3 (horizontal preview rows + full-grid drill-down), and auto-pagination.
// 画法与 Bravais 海报视图同源：颜色全取自 .android-touch-home 的主题变量，卡片是画廊卡片（AndroidGalleryCard），
// 手风琴平台栏 / 横滑预览的标题区只有发丝线与排版，没有圆角盒子。

const CAROUSEL_PREVIEW_LIMIT = 24;
const TRACK_ROW_HEIGHT_PX = 66;
const PAGINATION_LOOKAHEAD_ROWS = 4;
const DISC_FALLBACK_ICON = <Disc3 size={34} />;

const resolveTypeBadgeLabel = (
    groupTag: StreamingCardItem['groupTag'],
    t: (key: string) => string,
): string | null => {
    if (groupTag === 'collection') return t('android.badges.purchased');
    if (groupTag === 'wishlist') return t('android.badges.wishlist');
    if (groupTag === 'likes') return t('android.badges.likes');
    if (groupTag === 'track') return t('android.badges.single');
    if (groupTag === 'playlist') return t('android.badges.playlist');
    if (groupTag === 'daily') return t('android.badges.daily');
    if (groupTag === 'album') return t('android.badges.album');
    return null;
};

/** Prevents duplicated source prefixes such as "Bandcamp · Bandcamp Discover". */
export const formatStreamingSectionHeading = (providerLabel: string, title: string): string => {
    const cleanLabel = providerLabel.trim();
    const cleanTitle = title.trim();
    if (!cleanTitle) return cleanLabel;
    if (!cleanLabel) return cleanTitle;
    const lowerLabel = cleanLabel.toLowerCase();
    const lowerTitle = cleanTitle.toLowerCase();
    if (lowerTitle === lowerLabel) return cleanLabel;
    if (lowerTitle.startsWith(`${lowerLabel} `)) {
        const rest = cleanTitle.slice(cleanLabel.length).trim();
        if (rest) return `${cleanLabel} · ${rest}`;
    }
    return `${cleanLabel} · ${cleanTitle}`;
};

/** Strips a redundant leading platform prefix from a sub-section title shown inside an already-labeled platform group. */
export const formatStreamingSubSectionTitle = (providerLabel: string, title: string): string => {
    const cleanLabel = providerLabel.trim();
    const cleanTitle = title.trim();
    if (!cleanTitle) return cleanLabel;
    if (cleanLabel && cleanTitle.toLowerCase().startsWith(`${cleanLabel.toLowerCase()} `)) {
        const rest = cleanTitle.slice(cleanLabel.length).trim();
        if (rest) return rest;
    }
    return cleanTitle;
};

/** Returns the authoritative count to show on a section header or "All N" pill. */
export const resolveSectionDisplayCount = (
    section: Pick<StreamingSectionBlock, 'items' | 'totalCount'>,
): number => (
    section.totalCount !== undefined && section.totalCount > 0
        ? Math.max(section.totalCount, section.items.length)
        : section.items.length
);

/** Feed sections re-read on their own: SoundCloud's activity Feed and Bandcamp's Music Feed. */
export const isProviderFeedSection = (section: Pick<StreamingSectionBlock, 'id'>): boolean => (
    section.id.endsWith('-feed')
);

/** The Bandcamp Music Feed, whose header offers "play one song per album" as a queue. */
export const isBandcampMusicFeedSection = (section: Pick<StreamingSectionBlock, 'id'>): boolean => (
    section.id.endsWith(`:${MUSIC_FEED_SECTION}`)
);

const isMusicSubsection = (section: StreamingSectionBlock) => (
    isBandcampMusicFeedSection(section) || section.id.endsWith(`:${DISCOVER_SECTION}`)
);

const formatFeedDuration = (durationMs?: number): string => {
    if (!durationMs || !Number.isFinite(durationMs) || durationMs <= 0) return '';
    const totalSeconds = Math.floor(durationMs / 1000);
    return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;
};

export interface StreamingProviderAccordionGroup {
    id: OnlineProviderId;
    providerId: OnlineProviderId;
    providerLabel: string;
    providerMark: StreamingSectionBlock['providerMark'];
    providerAvatarUrl?: string;
    sections: StreamingSectionBlock[];
    totalCount: number;
    needsSignIn: boolean;
    signedIn: boolean;
}

/** Normalizes a streaming provider user avatar URL for Android section headers while protecting Bandcamp `00` photos. */
export const resolveStreamingProviderAvatarSrc = (avatarUrl?: string): string => {
    const trimmed = avatarUrl?.trim() ?? '';
    if (!trimmed) return '';
    const normalized = trimmed.replace(/^http:/i, 'https:');
    return getSizedCoverUrl(normalized, 96) || normalized;
};

/**
 * Aggregates multi-source sections by `providerId` so Scheme 1 accordion bars never exceed
 * one bar per selected platform (e.g., three selected platforms give at most three bars).
 */
export const groupStreamingSectionsByProvider = (
    sections: readonly StreamingSectionBlock[],
): StreamingProviderAccordionGroup[] => {
    const groups: StreamingProviderAccordionGroup[] = [];
    const byProvider = new Map<OnlineProviderId, StreamingProviderAccordionGroup>();
    for (const section of sections) {
        let group = byProvider.get(section.providerId);
        if (!group) {
            group = {
                id: section.providerId,
                providerId: section.providerId,
                providerLabel: section.providerLabel,
                providerMark: section.providerMark,
                ...(section.providerAvatarUrl ? { providerAvatarUrl: section.providerAvatarUrl } : {}),
                sections: [],
                totalCount: 0,
                needsSignIn: true,
                signedIn: false,
            };
            byProvider.set(section.providerId, group);
            groups.push(group);
        }
        group.sections.push(section);
        if (!group.providerAvatarUrl && section.providerAvatarUrl) {
            group.providerAvatarUrl = section.providerAvatarUrl;
        }
        if (!section.needsSignIn) {
            group.needsSignIn = false;
            group.totalCount += resolveSectionDisplayCount(section);
        }
        if (section.signedIn) {
            group.signedIn = true;
        }
    }
    return groups;
};

/** Formats the header label for a platform-level accordion bar: single-section groups keep their descriptive title; multi-section groups show the clean platform name. */
export const formatProviderAccordionHeading = (
    group: Pick<StreamingProviderAccordionGroup, 'providerLabel' | 'sections'>,
): string => {
    if (group.sections.length === 1 && !isMusicSubsection(group.sections[0])) {
        return formatStreamingSectionHeading(group.providerLabel, group.sections[0].title);
    }
    return group.providerLabel;
};

/** Resolves which accordion item should be expanded given current state and available items. */
export const resolveAccordionExpandedId = (
    requestedId: string | null | undefined,
    items: readonly { id: string }[],
): string | null => {
    if (items.length === 0) return null;
    if (requestedId === null) return null;
    if (requestedId !== undefined && items.some(item => item.id === requestedId)) {
        return requestedId;
    }
    return items[0].id;
};

/** Toggles an accordion item: tapping a collapsed bar expands it; tapping the active bar collapses it. */
export const toggleAccordionSectionId = (
    currentExpandedId: string | null,
    clickedId: string,
): string | null => (currentExpandedId === clickedId ? null : clickedId);

/** Resolves the active Scheme 3 full-grid section, or null if collapsed / stale. */
export const resolveExpandedCarouselSection = <T extends Pick<StreamingSectionBlock, 'id'>>(
    expandedId: string | null,
    sections: readonly T[],
): T | null => (expandedId ? (sections.find(section => section.id === expandedId) ?? null) : null);

/** Computes bottom safe clearance strictly above the floating mini-player and phone portrait bottom nav bar. */
export const computeStreamingBottomPadding = ({
    hasMiniPlayer,
    useLeftRail,
}: {
    hasMiniPlayer: boolean;
    useLeftRail: boolean;
}): string => {
    // 左栏（平板 / 横屏）没有底栏：只有迷你播放条（自身 52px，贴底 16px）。
    if (useLeftRail) {
        return hasMiniPlayer
            ? 'calc(var(--folia-safe-bottom) + 80px)'
            : 'calc(var(--folia-safe-bottom) + 28px)';
    }
    // 手机竖屏：底栏 50px + 8px；有歌时迷你播放条抬升至 62px + 自身 52px，底部保留 118px 清空区。
    return hasMiniPlayer
        ? 'calc(var(--folia-safe-bottom) + 118px)'
        : 'calc(var(--folia-safe-bottom) + 58px)';
};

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

/** Auto-loads the next page when scrolled near the bottom and provides a manual button (strictly manual for Bandcamp Music Feed). */
const SectionPaginationFooter: React.FC<SectionPaginationFooterProps> = ({
    section,
    scrollRootRef,
    onLoadMoreSection,
}) => {
    const { t } = useTranslation();
    const sentinelRef = useRef<HTMLDivElement | null>(null);
    const isManualOnly = isBandcampMusicFeedSection(section);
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
                        onClick={() => { void retryMusicFeed(); }}
                        className="android-chrome-button"
                    >
                        <RefreshCw size={14} />
                        <span>{t('android.actions.retry')}</span>
                    </button>
                </div>
            );
        }
        if (section.reachedEnd && !section.error) {
            return (
                <div className="flex flex-col items-center pt-5 pb-1">
                    <div role="status" className="android-body-text">{t('android.streaming.batch.end')}</div>
                </div>
            );
        }
        return null;
    }

    const buttonLabel = displayTotal > loadedCount
        ? t('android.streaming.loadMoreProgress', { loaded: loadedCount, total: displayTotal })
        : t('android.streaming.loadMore');

    return (
        <div className="flex flex-col items-center pt-5 pb-1">
            {!isManualOnly && <div ref={sentinelRef} aria-hidden="true" className="h-1 w-full" />}
            <button
                type="button"
                data-testid="android-load-more-btn"
                data-section-id={section.id}
                disabled={section.isLoadingMore}
                onClick={() => onLoadMoreSection(section)}
                className="android-chrome-button is-outlined tabular-nums"
            >
                {section.isLoadingMore && <Loader2 size={15} className="animate-spin" />}
                <span>{buttonLabel}</span>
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
const FeedSongList: React.FC<FeedSongListProps> = ({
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
const WindowedSectionGrid: React.FC<WindowedSectionGridProps> = ({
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
const StreamingProviderBadge: React.FC<StreamingProviderBadgeProps> = ({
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
const AccordionHeaderBar: React.FC<AccordionHeaderBarProps> = ({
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

export interface AndroidStreamingSectionListProps {
    sections: readonly StreamingSectionBlock[];
    columns: number;
    layoutMode: AndroidStreamingMultiSourceLayout;
    expandedCarouselSectionId: string | null;
    onExpandedCarouselSectionChange: (sectionId: string | null) => void;
    hasMiniPlayer: boolean;
    useLeftRail: boolean;
    showSourceBadges: boolean;
    selectedCollection: ProviderCollection | null;
    currentTrack?: SongResult | null;
    onPlaySong?: (song: SongResult, queue?: SongResult[]) => void;
    onSelectCollection: (collection: ProviderCollection) => void;
    onTriggerWebLogin: (providerId: OnlineProviderId) => void;
    onTriggerQrLogin: (providerId: OnlineProviderId, anchor?: HTMLElement | null) => void;
    onTriggerCookieLogin: (providerId: OnlineProviderId) => void;
    onRefresh: () => void;
    onRefreshProvider?: (providerId: OnlineProviderId) => void;
    onLoadMoreExplore?: (providerId: OnlineProviderId, sectionId: string, cursor: string) => void;
    onLoadMoreAlbums?: (providerId: OnlineProviderId) => void;
}

/** 左右留白跟着触控曲库视图的 gutter 走（手机 16px、平板 28px）。 */
const GUTTER_STYLE: React.CSSProperties = {
    paddingLeft: 'var(--android-gutter)',
    paddingRight: 'var(--android-gutter)',
};

const VirtualTrackRow = React.memo(function VirtualTrackRow({
    sectionId,
    item,
    trackIndex,
    isActive,
    onPlaySectionSong,
}: {
    sectionId: string;
    item: StreamingSongItem;
    trackIndex: number;
    isActive: boolean;
    onPlaySectionSong: (sectionId: string, song: SongResult) => void;
}) {
    const handlePlay = useCallback((song: SongResult) => {
        onPlaySectionSong(sectionId, song);
    }, [onPlaySectionSong, sectionId]);

    return (
        <FeedTrackRow
            item={item}
            index={trackIndex}
            isActive={isActive}
            onPlay={handlePlay}
        />
    );
});

type StreamingVirtualRow =
    | { kind: 'section-head'; section: StreamingSectionBlock; height: number }
    | { kind: 'notice-signin'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'notice-loading'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'notice-error'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'notice-empty'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'status-refresh'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'status-end'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'track-row'; section: StreamingSectionBlock; item: StreamingSongItem; trackIndex: number; height: number }
    | { kind: 'card-grid-row'; section: StreamingSectionBlock; items: readonly StreamingCardItem[]; startIndex: number; gridColumns: number; showSourceBadge: boolean; height: number }
    | { kind: 'pagination-footer'; section: StreamingSectionBlock; height: number; measureKey: string }
    | { kind: 'spacer'; height: number };

const buildSectionContentVirtualRows = (
    section: StreamingSectionBlock,
    columns: number,
    gridInnerWidth: number,
    showSourceBadge: boolean,
    measuredCardRowHeight?: number,
): StreamingVirtualRow[] => {
    const rows: StreamingVirtualRow[] = [];
    if (section.needsSignIn) {
        rows.push({ kind: 'notice-signin', section, height: 184, measureKey: `${section.id}:notice-signin` });
        return rows;
    }
    if (section.isLoading && section.items.length === 0) {
        rows.push({ kind: 'notice-loading', section, height: 80, measureKey: `${section.id}:notice-loading` });
        return rows;
    }
    const hasFailure = section.error;
    if (hasFailure && section.items.length === 0) {
        rows.push({ kind: 'notice-error', section, height: 104, measureKey: `${section.id}:notice-error:empty` });
        return rows;
    }
    const songs = section.songs ?? [];
    const hasSongs = songs.length > 0;
    if (section.items.length === 0 && !hasSongs) {
        rows.push({ kind: 'notice-empty', section, height: 80, measureKey: `${section.id}:notice-empty` });
        return rows;
    }
    if (hasFailure) {
        rows.push({ kind: 'notice-error', section, height: 104, measureKey: `${section.id}:notice-error:inline` });
    }
    if (section.refreshNotice && !hasFailure) {
        rows.push({
            kind: 'status-refresh',
            section,
            height: 34,
            measureKey: `${section.id}:status-refresh:${section.refreshNotice}`,
        });
    }
    if (hasSongs) {
        for (let i = 0; i < songs.length; i += 1) {
            rows.push({
                kind: 'track-row',
                section,
                item: songs[i],
                trackIndex: i,
                height: TRACK_ROW_HEIGHT_PX,
            });
        }
        if (section.hasMore || section.moreCursor || section.moreError) {
            rows.push({
                kind: 'pagination-footer',
                section,
                height: section.moreError ? 104 : 64,
                measureKey: `${section.id}:pagination-footer:${section.moreError ? 'error' : 'more'}`,
            });
        } else if (section.reachedEnd && !hasFailure) {
            rows.push({ kind: 'status-end', section, height: 34, measureKey: `${section.id}:status-end` });
        }
    }
    if (section.items.length > 0) {
        const gridColumns = isBandcampMusicFeedSection(section) ? Math.min(columns, 5) : columns;
        const cardRowHeight = measuredCardRowHeight ?? computeGalleryGridRowHeight(gridInnerWidth, gridColumns);
        const chunks = chunkItemsIntoRows(section.items, gridColumns);
        for (let rowIdx = 0; rowIdx < chunks.length; rowIdx += 1) {
            rows.push({
                kind: 'card-grid-row',
                section,
                items: chunks[rowIdx],
                startIndex: rowIdx * gridColumns,
                gridColumns,
                showSourceBadge,
                height: cardRowHeight,
            });
        }
        if (!hasSongs) {
            if (section.hasMore || section.moreCursor || section.moreError) {
                rows.push({
                    kind: 'pagination-footer',
                    section,
                    height: section.moreError ? 104 : 64,
                    measureKey: `${section.id}:pagination-footer:${section.moreError ? 'error' : 'more'}`,
                });
            } else if (section.reachedEnd && !hasFailure) {
                rows.push({ kind: 'status-end', section, height: 34, measureKey: `${section.id}:status-end` });
            }
        }
    }
    return rows;
};

/** Observes the natural rendered height of a single variable-height virtual status/footer row. */
const MeasuredVariableRow: React.FC<{
    measureKey: string;
    onMeasureRowHeight: (key: string, height: number) => void;
    className?: string;
    children: React.ReactNode;
}> = ({ measureKey, onMeasureRowHeight, className, children }) => {
    const contentRef = useRef<HTMLDivElement | null>(null);

    useLayoutEffect(() => {
        const node = contentRef.current;
        if (!node) return undefined;
        const measure = () => {
            const height = Math.ceil(node.getBoundingClientRect().height);
            if (height > 0) {
                onMeasureRowHeight(measureKey, height);
            }
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return undefined;
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, [measureKey, onMeasureRowHeight]);

    return (
        <div ref={contentRef} className={className}>
            {children}
        </div>
    );
};

interface VirtualStreamingRowProps {
    rows: readonly StreamingVirtualRow[];
    currentTrackKey: string | null;
    selectedCollection: ProviderCollection | null;
    onPlaySectionSong: (sectionId: string, song: SongResult) => void;
    onSelectCollection: (collection: ProviderCollection) => void;
    onLoadMoreSection: (section: StreamingSectionBlock) => void;
    onMeasureRowHeight: (key: string, height: number) => void;
    renderSectionHead: (section: StreamingSectionBlock, options?: { viewAll?: boolean }) => React.ReactNode;
    onTriggerWebLogin: (providerId: OnlineProviderId) => void;
    onTriggerQrLogin: (providerId: OnlineProviderId, anchor?: HTMLElement | null) => void;
    onTriggerCookieLogin: (providerId: OnlineProviderId) => void;
    onRefresh: () => void;
    onRefreshProvider?: (providerId: OnlineProviderId) => void;
}

function StreamingVirtualListRow({
    index,
    style,
    rows,
    currentTrackKey,
    selectedCollection,
    onPlaySectionSong,
    onSelectCollection,
    onLoadMoreSection,
    onMeasureRowHeight,
    renderSectionHead,
    onTriggerWebLogin,
    onTriggerQrLogin,
    onTriggerCookieLogin,
    onRefresh,
    onRefreshProvider,
}: RowComponentProps<VirtualStreamingRowProps>) {
    const { t } = useTranslation();
    if (index < 0 || index >= rows.length) return <div style={style} />;
    const row = rows[index];

    const rowStyle: React.CSSProperties = {
        ...style,
        ...GUTTER_STYLE,
        boxSizing: 'border-box',
    };

    switch (row.kind) {
        case 'spacer':
            return <div style={style} aria-hidden="true" />;

        case 'section-head':
            return (
                <div
                    style={rowStyle}
                    data-testid={`android-source-section-${row.section.providerId}`}
                    data-section-id={row.section.id}
                >
                    {renderSectionHead(row.section)}
                </div>
            );

        case 'notice-signin': {
            const usesWebLogin = (() => {
                try {
                    return omni.confirmsLoginInBrowser(row.section.providerId);
                } catch {
                    return false;
                }
            })();
            const hasCookieForm = Boolean(omni.getLoginForm(row.section.providerId));
            return (
                <div style={rowStyle}>
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="py-1.5"
                    >
                        <div className="android-notice">
                            <div className="android-notice-title">
                                {t('android.streaming.sectionSignInTitle', { provider: row.section.providerLabel })}
                            </div>
                            <p className="android-body-text mt-1">
                                {t('android.streaming.sectionSignInHint', { provider: row.section.providerLabel })}
                            </p>
                            <div className="android-notice-actions">
                                {usesWebLogin ? (
                                    <button
                                        type="button"
                                        data-testid={`android-signin-web-${row.section.providerId}`}
                                        onClick={() => onTriggerWebLogin(row.section.providerId)}
                                        className="android-chrome-button is-primary"
                                    >
                                        <Globe size={16} />
                                        <span>{t('android.actions.webLogin')}</span>
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        data-testid="android-qr-login-btn"
                                        onClick={event => onTriggerQrLogin(row.section.providerId, event.currentTarget)}
                                        className="android-chrome-button is-primary"
                                    >
                                        <QrCode size={16} />
                                        <span>{t('android.actions.qrLogin')}</span>
                                    </button>
                                )}
                                {(hasCookieForm || !usesWebLogin) && (
                                    <button
                                        type="button"
                                        data-testid={`android-signin-cookie-${row.section.providerId}`}
                                        onClick={() => onTriggerCookieLogin(row.section.providerId)}
                                        className="android-chrome-button"
                                    >
                                        <KeyRound size={16} />
                                        <span>{t('android.actions.cookieLogin')}</span>
                                    </button>
                                )}
                            </div>
                        </div>
                    </MeasuredVariableRow>
                </div>
            );
        }

        case 'notice-loading':
            return (
                <div style={rowStyle}>
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="py-1.5"
                    >
                        <div className="android-notice android-body-text flex items-center gap-2.5">
                            <Loader2 size={18} className="animate-spin" />
                            <span>{t('android.meta.loadingTracks')}</span>
                        </div>
                    </MeasuredVariableRow>
                </div>
            );

        case 'notice-error':
            return (
                <div style={rowStyle} data-section-id={row.section.id}>
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="py-1.5"
                    >
                        <div role="alert" className="android-notice android-body-text flex items-center justify-between gap-3">
                            <span>{t('android.meta.loadFailed')}</span>
                            <button
                                type="button"
                                onClick={() => {
                                    if (isBandcampMusicFeedSection(row.section)) void retryMusicFeed();
                                    else if (onRefreshProvider && isMusicSubsection(row.section)) onRefreshProvider(row.section.providerId);
                                    else onRefresh();
                                }}
                                className="android-chrome-button"
                            >
                                <RefreshCw size={14} />
                                <span>{t('android.actions.retry')}</span>
                            </button>
                        </div>
                    </MeasuredVariableRow>
                </div>
            );

        case 'notice-empty':
            return (
                <div style={rowStyle}>
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="py-1.5"
                    >
                        <div className="android-notice android-body-text">
                            {t('android.streaming.sectionEmpty', { provider: row.section.providerLabel })}
                        </div>
                    </MeasuredVariableRow>
                </div>
            );

        case 'status-refresh':
            return (
                <div style={rowStyle} data-section-id={row.section.id}>
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="flex items-center py-1"
                    >
                        <div role="status" data-testid="android-feed-refresh-notice" className="android-body-text">
                            {t(`android.streaming.refresh${row.section.refreshNotice === 'new' ? 'New' : 'Unchanged'}`)}
                        </div>
                    </MeasuredVariableRow>
                </div>
            );

        case 'status-end':
            return (
                <div style={rowStyle} data-section-id={row.section.id}>
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="flex items-center py-1"
                    >
                        <div role="status" className="android-body-text">{t('android.streaming.batch.end')}</div>
                    </MeasuredVariableRow>
                </div>
            );

        case 'track-row': {
            const isActive = currentTrackKey !== null && getPlaybackSongKey(row.item.song) === currentTrackKey;
            return (
                <div style={rowStyle} data-section-id={row.section.id}>
                    <VirtualTrackRow
                        sectionId={row.section.id}
                        item={row.item}
                        trackIndex={row.trackIndex}
                        isActive={isActive}
                        onPlaySectionSong={onPlaySectionSong}
                    />
                </div>
            );
        }

        case 'card-grid-row':
            return (
                <div style={rowStyle} data-section-id={row.section.id}>
                    <div
                        className="android-gallery-grid"
                        style={{ gridTemplateColumns: `repeat(${row.gridColumns}, minmax(0, 1fr))` }}
                    >
                        {row.items.map((item, colIdx) => {
                            const isSelected = selectedCollection !== null
                                && selectedCollection.id === item.collection.id
                                && selectedCollection.type === item.collection.type
                                && selectedCollection.providerId === item.providerId;
                            return (
                                <AndroidStreamingCard
                                    key={`${item.providerId}:${item.collection.type}:${item.collection.id}:${row.startIndex + colIdx}`}
                                    item={item}
                                    isSelected={isSelected}
                                    showSourceBadge={row.showSourceBadge}
                                    onSelect={onSelectCollection}
                                />
                            );
                        })}
                    </div>
                </div>
            );

        case 'pagination-footer': {
            const hasMore = Boolean(row.section.hasMore || row.section.moreCursor) && !row.section.moreError;
            if (!hasMore) {
                return row.section.moreError ? (
                    <div style={rowStyle} data-section-id={row.section.id}>
                        <MeasuredVariableRow
                            measureKey={row.measureKey}
                            onMeasureRowHeight={onMeasureRowHeight}
                            className="py-1.5"
                        >
                            <div role="alert" className="android-notice android-body-text flex items-center justify-between gap-3">
                                <span>{t('android.meta.loadFailed')}</span>
                                <button
                                    type="button"
                                    data-testid="android-feed-more-retry-btn"
                                    onClick={() => { void retryMusicFeed(); }}
                                    className="android-chrome-button"
                                >
                                    <RefreshCw size={14} />
                                    <span>{t('android.actions.retry')}</span>
                                </button>
                            </div>
                        </MeasuredVariableRow>
                    </div>
                ) : <div style={style} />;
            }
            const displayTotal = resolveSectionDisplayCount(row.section);
            const loadedCount = row.section.items.length;
            const buttonLabel = displayTotal > loadedCount
                ? t('android.streaming.loadMoreProgress', { loaded: loadedCount, total: displayTotal })
                : t('android.streaming.loadMore');
            return (
                <div style={rowStyle} data-section-id={row.section.id}>
                    <MeasuredVariableRow
                        measureKey={row.measureKey}
                        onMeasureRowHeight={onMeasureRowHeight}
                        className="flex flex-col items-center justify-center py-2.5"
                    >
                        <button
                            type="button"
                            data-testid="android-load-more-btn"
                            data-section-id={row.section.id}
                            disabled={row.section.isLoadingMore}
                            onClick={() => onLoadMoreSection(row.section)}
                            className="android-chrome-button is-outlined tabular-nums"
                        >
                            {row.section.isLoadingMore && <Loader2 size={15} className="animate-spin" />}
                            <span>{buttonLabel}</span>
                        </button>
                    </MeasuredVariableRow>
                </div>
            );
        }
    }
}

export const AndroidStreamingSectionList: React.FC<AndroidStreamingSectionListProps> = ({
    sections,
    columns,
    layoutMode,
    expandedCarouselSectionId,
    onExpandedCarouselSectionChange,
    hasMiniPlayer,
    useLeftRail,
    showSourceBadges,
    selectedCollection,
    currentTrack,
    onPlaySong,
    onSelectCollection,
    onTriggerWebLogin,
    onTriggerQrLogin,
    onTriggerCookieLogin,
    onRefresh,
    onRefreshProvider,
    onLoadMoreExplore,
    onLoadMoreAlbums,
}) => {
    const { t } = useTranslation();
    const [requestedAccordionId, setRequestedAccordionId] = useState<string | null | undefined>(undefined);
    const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
    const pendingAnchor = useRef<HTMLElement | null>(null);
    const [queueLoadingProvider, setQueueLoadingProvider] = useState<OnlineProviderId | null>(null);
    const [virtualContainerEl, setVirtualContainerEl] = useState<HTMLDivElement | null>(null);
    const accordionScrollRef = useRef<HTMLDivElement | null>(null);
    const [accordionScrollEl, setAccordionScrollEl] = useState<HTMLDivElement | null>(null);
    const setAccordionScrollNode = useCallback((node: HTMLDivElement | null) => {
        accordionScrollRef.current = node;
        setAccordionScrollEl(node);
    }, []);
    const singleScrollRef = useRef<HTMLDivElement | null>(null);
    const containerWidth = useElementContentWidth(virtualContainerEl);
    const accordionInnerWidth = useElementContentWidth(accordionScrollEl);
    const gridInnerWidth = useMemo(() => {
        const gutter = computeGalleryGridGutter();
        return Math.max(120, Math.round(containerWidth - gutter * 2));
    }, [containerWidth]);

    const sectionQueuesRef = useRef<Map<string, SongResult[]>>(new Map());
    useMemo(() => {
        const map = new Map<string, SongResult[]>();
        for (const section of sections) {
            if (section.songs && section.songs.length > 0) {
                map.set(section.id, section.songs.map(item => item.song));
            }
        }
        sectionQueuesRef.current = map;
    }, [sections]);

    const handlePlaySectionSong = useCallback((sectionId: string, song: SongResult) => {
        onPlaySong?.(song, sectionQueuesRef.current.get(sectionId));
    }, [onPlaySong]);

    const currentTrackKey = currentTrack ? getPlaybackSongKey(currentTrack) : null;

    const providerGroups = useMemo(
        () => groupStreamingSectionsByProvider(sections),
        [sections],
    );
    const resolvedAccordionId = resolveAccordionExpandedId(requestedAccordionId, providerGroups);
    const expandedCarouselSection = layoutMode === 'carousel'
        ? resolveExpandedCarouselSection(expandedCarouselSectionId, sections)
        : null;

    // Auto-clear stale carousel sub-view state if the active section disappeared after source/account changes.
    useEffect(() => {
        if (expandedCarouselSectionId && !resolveExpandedCarouselSection(expandedCarouselSectionId, sections)) {
            onExpandedCarouselSectionChange(null);
        }
    }, [expandedCarouselSectionId, onExpandedCarouselSectionChange, sections]);

    // 统一滚动流里切换展开平台时，把刚展开的那根平台栏对齐到滚动容器顶部：点下面那根栏后，上方收起的
    // 内容会把它顶走、内容落在视口外。收起全部时不动滚动位置。
    useLayoutEffect(() => {
        const container = accordionScrollRef.current;
        if (!container || !resolvedAccordionId) return;
        const header = container.querySelector<HTMLElement>(
            `[data-testid="android-accordion-header-${resolvedAccordionId}"]`,
        );
        if (!header) return;
        const paddingTop = parseFloat(getComputedStyle(container).paddingTop) || 0;
        const delta = (header.parentElement ?? header).getBoundingClientRect().top - container.getBoundingClientRect().top - paddingTop;
        if (Math.abs(delta) > 1) {
            container.scrollTop += delta;
        }
    }, [resolvedAccordionId]);

    const alignSubsection = useCallback((subsection: HTMLElement | null) => {
        const container = accordionScrollRef.current;
        if (!subsection || !container?.contains(subsection)) return;
        const offset = parseFloat(getComputedStyle(subsection).getPropertyValue('--android-provider-height')) || 0;
        container.scrollTop += subsection.getBoundingClientRect().top - container.getBoundingClientRect().top - offset;
    }, []);

    useLayoutEffect(() => {
        alignSubsection(pendingAnchor.current);
        pendingAnchor.current = null;
    }, [alignSubsection, collapsed]);

    const handleLoadMoreSection = useCallback((section: StreamingSectionBlock) => {
        if (section.isLoadingMore || section.isLoading) return;
        if (isBandcampMusicFeedSection(section)) {
            void loadMoreMusicFeed();
            return;
        }
        if (section.paginationKind === 'albums') {
            onLoadMoreAlbums?.(section.providerId);
            return;
        }
        if (section.moreCursor) {
            onLoadMoreExplore?.(section.providerId, section.id, section.moreCursor);
        }
    }, [onLoadMoreAlbums, onLoadMoreExplore]);

    const handleToggleAccordion = useCallback((providerId: OnlineProviderId) => {
        setRequestedAccordionId(prev => {
            const current = resolveAccordionExpandedId(prev, providerGroups);
            return toggleAccordionSectionId(current, providerId);
        });
    }, [providerGroups]);

    const handlePlayBandcampQueue = useCallback(async (section: StreamingSectionBlock) => {
        if (queueLoadingProvider !== null) return;
        const owner = currentMusicFeedOwner();
        setQueueLoadingProvider(section.providerId);
        try {
            await playBandcampFeedQueue(
                section.items.map(item => item.collection),
                (song, queue) => {
                    if (currentMusicFeedOwner() === owner) onPlaySong?.(song, queue);
                },
            );
        } finally {
            setQueueLoadingProvider(null);
        }
    }, [onPlaySong, queueLoadingProvider]);

    /** Feed-header actions: Bandcamp's "one song per album" queue and the section's own refresh button. */
    const renderFeedActions = useCallback((section: StreamingSectionBlock) => {
        const queueBusy = queueLoadingProvider === section.providerId;
        const refreshing = Boolean(section.isRefreshing);
        const showQueue = isBandcampMusicFeedSection(section);
        const showRefresh = Boolean(onRefreshProvider) && isProviderFeedSection(section);
        const queueLabel = t(queueBusy ? 'android.streaming.preparingQueue' : 'android.streaming.playQueueOnePerAlbum');
        const refreshLabel = section.batchAction
            ? t(`android.streaming.batch.${section.batchAction}`)
            : showQueue
                ? t('android.streaming.batch.latest')
                : t('android.actions.refresh');
        if (!showQueue && !showRefresh) return null;
        return (
            <>
                {showQueue && (
                    <button
                        type="button"
                        data-testid="android-bandcamp-queue-btn"
                        data-section-id={section.id}
                        disabled={queueBusy || refreshing || section.items.length === 0}
                        aria-label={queueLabel}
                        title={queueLabel}
                        onClick={() => { void handlePlayBandcampQueue(section); }}
                        className="android-feed-action is-icon"
                    >
                        {queueBusy
                            ? <Loader2 size={14} className="animate-spin" />
                            : <ListVideo size={18} />}
                    </button>
                )}
                {showRefresh && (
                    <button
                        type="button"
                        data-testid="android-feed-refresh-btn"
                        data-section-id={section.id}
                        disabled={refreshing || queueBusy}
                        aria-label={refreshLabel}
                        title={refreshLabel}
                        onClick={event => {
                            if (showQueue) {
                                alignSubsection(event.currentTarget.closest('section'));
                                void refreshMusicFeed();
                            } else {
                                onRefreshProvider?.(section.providerId);
                            }
                        }}
                        className="android-feed-action is-icon"
                    >
                        <RefreshCw size={15} className={refreshing ? 'animate-spin' : undefined} />
                    </button>
                )}
            </>
        );
    }, [alignSubsection, handlePlayBandcampQueue, onRefreshProvider, queueLoadingProvider, t]);

    const accordionLayoutSignal = useMemo(
        () => `${resolvedAccordionId ?? ''}:${collapsed.size}:${sections.map(s => `${s.id}:${s.items.length}:${s.songs?.length ?? 0}`).join(',')}`,
        [collapsed.size, resolvedAccordionId, sections],
    );

    const renderSectionStatusOrGrid = (
        section: StreamingSectionBlock,
        scrollRootRef: React.RefObject<HTMLDivElement | null>,
    ) => {
        const usesWebLogin = (() => {
            try {
                return omni.confirmsLoginInBrowser(section.providerId);
            } catch {
                return false;
            }
        })();
        const hasCookieForm = Boolean(omni.getLoginForm(section.providerId));

        if (section.needsSignIn) {
            return (
                <div className="android-notice">
                    <div className="android-notice-title">
                        {t('android.streaming.sectionSignInTitle', { provider: section.providerLabel })}
                    </div>
                    <p className="android-body-text mt-1">
                        {t('android.streaming.sectionSignInHint', { provider: section.providerLabel })}
                    </p>
                    <div className="android-notice-actions">
                        {usesWebLogin ? (
                            <button
                                type="button"
                                data-testid={`android-signin-web-${section.providerId}`}
                                onClick={() => onTriggerWebLogin(section.providerId)}
                                className="android-chrome-button is-primary"
                            >
                                <Globe size={16} />
                                <span>{t('android.actions.webLogin')}</span>
                            </button>
                        ) : (
                            <button
                                type="button"
                                data-testid="android-qr-login-btn"
                                onClick={event => onTriggerQrLogin(section.providerId, event.currentTarget)}
                                className="android-chrome-button is-primary"
                            >
                                <QrCode size={16} />
                                <span>{t('android.actions.qrLogin')}</span>
                            </button>
                        )}
                        {(hasCookieForm || !usesWebLogin) && (
                            <button
                                type="button"
                                data-testid={`android-signin-cookie-${section.providerId}`}
                                onClick={() => onTriggerCookieLogin(section.providerId)}
                                className="android-chrome-button"
                            >
                                <KeyRound size={16} />
                                <span>{t('android.actions.cookieLogin')}</span>
                            </button>
                        )}
                    </div>
                </div>
            );
        }

        if (section.isLoading && section.items.length === 0) {
            return (
                <div className="android-notice android-body-text flex items-center gap-2.5">
                    <Loader2 size={18} className="animate-spin" />
                    <span>{t('android.meta.loadingTracks')}</span>
                </div>
            );
        }

        const failure = section.error && (
            <div role="alert" className="android-notice android-body-text flex items-center justify-between gap-3">
                <span>{t('android.meta.loadFailed')}</span>
                <button
                    type="button"
                    onClick={() => {
                        if (isBandcampMusicFeedSection(section)) void retryMusicFeed();
                        else if (onRefreshProvider && isMusicSubsection(section)) onRefreshProvider(section.providerId);
                        else onRefresh();
                    }}
                    className="android-chrome-button"
                >
                    <RefreshCw size={14} />
                    <span>{t('android.actions.retry')}</span>
                </button>
            </div>
        );
        if (failure && section.items.length === 0) return failure;

        const hasSongs = (section.songs?.length ?? 0) > 0;
        if (section.items.length === 0 && !hasSongs) {
            return (
                <div className="android-notice android-body-text">
                    {t('android.streaming.sectionEmpty', { provider: section.providerLabel })}
                </div>
            );
        }

        const gridColumns = isBandcampMusicFeedSection(section) ? Math.min(columns, 5) : columns;
        return (
            <>
                {failure}
                {section.refreshNotice && !failure && (
                    <div role="status" data-testid="android-feed-refresh-notice" className="android-body-text">
                        {t(`android.streaming.refresh${section.refreshNotice === 'new' ? 'New' : 'Unchanged'}`)}
                    </div>
                )}
                {hasSongs && (
                    <FeedSongList
                        section={section}
                        currentTrack={currentTrack}
                        onPlaySong={onPlaySong}
                        scrollRootRef={scrollRootRef}
                        onLoadMoreSection={handleLoadMoreSection}
                        layoutSignal={accordionLayoutSignal}
                    />
                )}
                {section.items.length > 0 && (
                    <>
                        <WindowedSectionGrid
                            items={section.items}
                            gridColumns={gridColumns}
                            fallbackWidth={scrollRootRef === accordionScrollRef ? accordionInnerWidth : gridInnerWidth}
                            showSourceBadge={showSourceBadges && scrollRootRef !== accordionScrollRef}
                            selectedCollection={selectedCollection}
                            onSelectCollection={onSelectCollection}
                            scrollRootRef={scrollRootRef}
                            layoutSignal={accordionLayoutSignal}
                        />
                        {!hasSongs && (
                            <SectionPaginationFooter
                                section={section}
                                scrollRootRef={scrollRootRef}
                                onLoadMoreSection={handleLoadMoreSection}
                            />
                        )}
                    </>
                )}
            </>
        );
    };

    const renderOptionalFeedSignInButton = useCallback((section: StreamingSectionBlock) => {
        if (section.signedIn || section.needsSignIn) return null;
        const usesWebLogin = (() => {
            try {
                return omni.confirmsLoginInBrowser(section.providerId);
            } catch {
                return false;
            }
        })();
        return usesWebLogin ? (
            <button
                type="button"
                data-testid={`android-section-weblogin-${section.providerId}`}
                onClick={() => onTriggerWebLogin(section.providerId)}
                className="android-chrome-button shrink-0"
            >
                <Globe size={14} />
                <span>{t('android.streaming.signInForFeed')}</span>
            </button>
        ) : (
            <button
                type="button"
                onClick={event => onTriggerQrLogin(section.providerId, event.currentTarget)}
                className="android-chrome-button shrink-0"
            >
                <LogIn size={14} />
                <span>{t('android.actions.signInRequired')}</span>
            </button>
        );
    }, [onTriggerQrLogin, onTriggerWebLogin, t]);

    /** 分区标题行：平台头像 + 标题 + 数量；右边是「全部 N ›」或登录入口。 */
    const renderSectionHead = useCallback((section: StreamingSectionBlock, options: { viewAll?: boolean } = {}) => {
        const displayCount = resolveSectionDisplayCount(section);
        return (
            <div className="android-section-head">
                <div className="flex min-w-0 items-center gap-2.5">
                    <StreamingProviderBadge
                        providerId={section.providerId}
                        providerMark={section.providerMark}
                        avatarUrl={section.providerAvatarUrl}
                    />
                    <h2 className="android-section-title">
                        {formatStreamingSectionHeading(section.providerLabel, section.title)}
                    </h2>
                    {!section.needsSignIn && displayCount > 0 && (
                        <span data-testid="android-section-count" className="android-section-count">
                            {displayCount}
                        </span>
                    )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                    {renderFeedActions(section)}
                    {options.viewAll
                        ? (displayCount > 0 || section.items.length > 0) && (
                            <button
                                type="button"
                                data-testid="android-carousel-all-btn"
                                data-section-id={section.id}
                                onClick={() => onExpandedCarouselSectionChange(section.id)}
                                className="android-view-all"
                            >
                                <span>{t('android.streaming.viewAllCount', { count: displayCount })}</span>
                                <ChevronRight size={14} />
                            </button>
                        )
                        : renderOptionalFeedSignInButton(section)}
                </div>
            </div>
        );
    }, [onExpandedCarouselSectionChange, renderFeedActions, renderOptionalFeedSignInButton, t]);

    const safeBottomPx = useSafeAreaBottomPx();
    const scrollBottomPadding = computeStreamingBottomPadding({
        hasMiniPlayer,
        useLeftRail,
    });
    const scrollBottomPaddingPx = computeStreamingBottomPaddingPx({
        hasMiniPlayer,
        useLeftRail,
        safeBottomPx,
    });
    const [measuredRowHeights, setMeasuredRowHeights] = useState<Record<string, number>>({});
    const handleMeasureRowHeight = useCallback((key: string, height: number) => {
        setMeasuredRowHeights(prev => {
            const current = prev[key];
            if (current !== undefined && Math.abs(current - height) <= 1) return prev;
            return { ...prev, [key]: height };
        });
    }, []);

    const isSingleMode = sections.length === 1 && !(layoutMode === 'accordion' && isMusicSubsection(sections[0]));
    const isAccordionMode = !isSingleMode && layoutMode === 'accordion';
    const activeVirtualSection = isSingleMode
        ? sections[0]
        : (!isAccordionMode ? expandedCarouselSection : null);
    const activeVirtualGridColumns = activeVirtualSection && isBandcampMusicFeedSection(activeVirtualSection)
        ? Math.min(columns, 5)
        : columns;
    const [virtualRenderedKey, setVirtualRenderedKey] = useState('0:0');
    const { rowStride: measuredVirtualCardRowHeight } = useMeasuredGalleryRowStride(
        virtualContainerEl,
        gridInnerWidth,
        activeVirtualGridColumns,
        `${activeVirtualSection?.id ?? ''}:${activeVirtualSection?.items.length ?? 0}:${virtualRenderedKey}`,
    );

    const virtualRows = useMemo<StreamingVirtualRow[]>(() => {
        if (sections.length === 0) return [];
        const rows: StreamingVirtualRow[] = [];

        if (isSingleMode) {
            const onlySection = sections[0];
            rows.push({ kind: 'section-head', section: onlySection, height: 52 });
            rows.push(...buildSectionContentVirtualRows(
                onlySection,
                columns,
                gridInnerWidth,
                showSourceBadges,
                measuredVirtualCardRowHeight,
            ));
            rows.push({ kind: 'spacer', height: scrollBottomPaddingPx });
            return rows;
        }

        if (!isAccordionMode && expandedCarouselSection !== null) {
            rows.push(...buildSectionContentVirtualRows(
                expandedCarouselSection,
                columns,
                gridInnerWidth,
                showSourceBadges,
                measuredVirtualCardRowHeight,
            ));
            rows.push({ kind: 'spacer', height: scrollBottomPaddingPx });
            return rows;
        }

        return rows;
    }, [
        columns,
        expandedCarouselSection,
        gridInnerWidth,
        isAccordionMode,
        isSingleMode,
        measuredVirtualCardRowHeight,
        scrollBottomPaddingPx,
        sections,
        showSourceBadges,
    ]);

    const getRowHeight = useCallback(
        (index: number) => {
            const row = virtualRows[index];
            if (!row) return 64;
            if ('measureKey' in row) {
                const measured = measuredRowHeights[row.measureKey];
                if (measured !== undefined && measured > 0) return measured;
            }
            return row.height;
        },
        [measuredRowHeights, virtualRows],
    );

    const handleRowsRendered = useCallback((visibleRows: { startIndex: number; stopIndex: number }) => {
        const nextKey = `${visibleRows.startIndex}:${visibleRows.stopIndex}`;
        setVirtualRenderedKey(prev => (prev === nextKey ? prev : nextKey));
        const scanEnd = Math.min(virtualRows.length - 1, visibleRows.stopIndex + PAGINATION_LOOKAHEAD_ROWS);
        const triggered = new Set<string>();
        for (let i = Math.max(0, visibleRows.startIndex); i <= scanEnd; i += 1) {
            const row = virtualRows[i];
            if (row.kind !== 'pagination-footer') continue;
            const section = row.section;
            if (triggered.has(section.id)) continue;
            if (isBandcampMusicFeedSection(section)) continue;
            if (section.isLoadingMore || section.isLoading || section.moreError) continue;
            if (!section.hasMore && !section.moreCursor) continue;
            triggered.add(section.id);
            handleLoadMoreSection(section);
        }
    }, [handleLoadMoreSection, virtualRows]);

    const renderMusicSubsection = (section: StreamingSectionBlock) => {
        const open = !collapsed.has(section.id);
        const contentId = `android-content-${section.id}`;
        return (
            <section
                key={section.id}
                data-testid={`android-accordion-subsection-${section.id}`}
                data-section-id={section.id}
                data-provider-id={section.providerId}
                className="android-music-section"
            >
                <div className="android-music-bar">
                    <h3 className="min-w-0 flex-1">
                        <button
                            type="button"
                            className="android-music-toggle"
                            data-testid={`android-subsection-toggle-${section.id}`}
                            aria-controls={contentId}
                            aria-expanded={open}
                            onClick={event => {
                                pendingAnchor.current = event.currentTarget.closest('section');
                                setCollapsed(previous => {
                                    const next = new Set(previous);
                                    if (open) next.add(section.id);
                                    else next.delete(section.id);
                                    return next;
                                });
                            }}
                        >
                            <span className="truncate">{formatStreamingSubSectionTitle(section.providerLabel, section.title)}</span>
                            {!section.isLoading && (
                                <span data-testid="android-subsection-count" className="android-section-count">
                                    {section.items.length}
                                </span>
                            )}
                            <span aria-hidden="true" className="android-music-chevron">
                                {open ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
                            </span>
                        </button>
                    </h3>
                    {open && (
                        <div className="relative flex shrink-0 items-center">
                            {renderFeedActions(section)}
                            {renderOptionalFeedSignInButton(section)}
                        </div>
                    )}
                </div>
                <div id={contentId} hidden={!open} aria-busy={section.isLoading || section.isRefreshing} className="space-y-3 py-3">
                    {open && renderSectionStatusOrGrid(section, accordionScrollRef)}
                </div>
            </section>
        );
    };

    const virtualRowProps = useMemo<VirtualStreamingRowProps>(() => ({
        rows: virtualRows,
        currentTrackKey,
        selectedCollection,
        onPlaySectionSong: handlePlaySectionSong,
        onSelectCollection,
        onLoadMoreSection: handleLoadMoreSection,
        onMeasureRowHeight: handleMeasureRowHeight,
        renderSectionHead,
        onTriggerWebLogin,
        onTriggerQrLogin,
        onTriggerCookieLogin,
        onRefresh,
        onRefreshProvider,
    }), [
        currentTrackKey,
        handleLoadMoreSection,
        handleMeasureRowHeight,
        handlePlaySectionSong,
        onRefresh,
        onRefreshProvider,
        onSelectCollection,
        onTriggerCookieLogin,
        onTriggerQrLogin,
        onTriggerWebLogin,
        renderSectionHead,
        selectedCollection,
        virtualRows,
    ]);

    if (sections.length === 0) {
        return (
            <div className="android-body-text flex flex-1 flex-col items-center justify-center gap-3 px-6 py-20 text-center">
                <span>{t('android.streaming.noSourceSelected')}</span>
            </div>
        );
    }

    // Single-section fast path: render virtualized full grid directly without redundant accordion bars or "All ›" detour.
    if (isSingleMode) {
        const onlySection = sections[0];
        return (
            <div
                ref={setVirtualContainerEl}
                data-testid="android-streaming-sections"
                data-layout-mode="single"
                data-section-id={onlySection.id}
                className="android-scroll flex min-h-0 flex-1 flex-col overflow-hidden pt-1"
            >
                <List
                    className="flex-1"
                    rowComponent={StreamingVirtualListRow}
                    rowCount={virtualRows.length}
                    rowHeight={getRowHeight}
                    rowProps={virtualRowProps}
                    overscanCount={4}
                    onRowsRendered={handleRowsRendered}
                />
            </div>
        );
    }

    // Scheme 1: Platform-Grouped Accordion in one unified vertical scroll flow with windowed section grids/lists.
    // 平台栏不再上下钉死：每个平台一根栏，按顺序排在同一个滚动容器里，展开的那一个把内容紧跟在自己下面。
    // 这样展开后往下滑，上面的栏和下面的栏都跟着滚出视口——接多少个流媒体都不会把中间的展示区夹扁。
    if (isAccordionMode) {
        return (
            <div
                ref={setAccordionScrollNode}
                data-testid="android-streaming-sections"
                data-layout-mode="accordion"
                className="android-scroll flex-1 overflow-y-auto"
                style={{ ...GUTTER_STYLE, paddingBottom: scrollBottomPadding }}
            >
                {providerGroups.map(group => {
                    const isExpanded = resolvedAccordionId === group.id;
                    const musicSections = group.sections.some(isMusicSubsection);
                    return (
                        <div key={group.providerId} data-testid={`android-accordion-group-${group.providerId}`}>
                            <AccordionHeaderBar
                                group={group}
                                expanded={isExpanded}
                                onToggle={handleToggleAccordion}
                            />
                            {isExpanded && (
                                <div
                                    data-testid="android-accordion-body"
                                    data-provider-id={group.providerId}
                                    data-section-count={group.sections.length}
                                    className={musicSections ? 'android-music-sections' : 'pt-2 pb-3'}
                                >
                                    {!musicSections && !group.signedIn && !group.needsSignIn && group.sections[0] && (
                                        <div className="mb-3 flex justify-end">
                                            {renderOptionalFeedSignInButton(group.sections[0])}
                                        </div>
                                    )}
                                    {musicSections ? group.sections.map(renderMusicSubsection) : group.sections.length === 1 ? (
                                        <>
                                            {isProviderFeedSection(group.sections[0]) && (
                                                <div className="flex items-center justify-end gap-1 pb-2">
                                                    {renderFeedActions(group.sections[0])}
                                                </div>
                                            )}
                                            {renderSectionStatusOrGrid(group.sections[0], accordionScrollRef)}
                                        </>
                                    ) : (
                                        <div className="space-y-5">
                                            {group.sections.map(subSection => {
                                                const subCount = resolveSectionDisplayCount(subSection);
                                                return (
                                                    <section
                                                        key={subSection.id}
                                                        data-testid={`android-accordion-subsection-${subSection.id}`}
                                                        data-section-id={subSection.id}
                                                        data-provider-id={subSection.providerId}
                                                        className="space-y-3.5"
                                                    >
                                                        <div className="android-section-head">
                                                            <div className="flex min-w-0 items-center gap-2.5">
                                                                <i
                                                                    className="android-gallery-dot"
                                                                    style={{ backgroundColor: group.providerMark.color }}
                                                                    aria-hidden="true"
                                                                />
                                                                <h3 className="android-section-title text-[15px]">
                                                                    {formatStreamingSubSectionTitle(group.providerLabel, subSection.title)}
                                                                </h3>
                                                            </div>
                                                            <div className="flex shrink-0 items-center gap-1">
                                                                {renderFeedActions(subSection)}
                                                                {!subSection.needsSignIn && subCount > 0 && (
                                                                    <span data-testid="android-subsection-count" className="android-section-count">
                                                                        {subCount}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                        {renderSectionStatusOrGrid(subSection, accordionScrollRef)}
                                                    </section>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    );
                })}
                {resolvedAccordionId === null && (
                    <div className="android-body-text flex items-center justify-center px-4 pt-10 text-center">
                        {t('android.streaming.accordionCollapsedHint')}
                    </div>
                )}
            </div>
        );
    }

    // Scheme 3 Expanded Sub-View: full multi-column virtualized vertical grid with sticky back bar & infinite pagination.
    if (expandedCarouselSection !== null) {
        const displayCount = resolveSectionDisplayCount(expandedCarouselSection);
        return (
            <div
                data-testid="android-streaming-sections"
                data-layout-mode="carousel-expanded"
                className="android-carousel-expanded flex min-h-0 flex-1 flex-col overflow-hidden"
            >
                <div
                    data-testid="android-carousel-expanded-header"
                    className="flex shrink-0 items-center justify-between gap-2.5"
                    style={{ ...GUTTER_STYLE, borderBottom: '1px solid var(--android-hairline)' }}
                >
                    <button
                        type="button"
                        data-testid="android-carousel-back-btn"
                        onClick={() => onExpandedCarouselSectionChange(null)}
                        className="android-chrome-button min-w-0 !justify-start !px-0"
                    >
                        <ArrowLeft size={18} className="shrink-0" />
                        <span className="shrink-0">{t('android.streaming.carouselBack')}</span>
                        <span className="opacity-35" aria-hidden="true">·</span>
                        <StreamingProviderBadge
                            providerId={expandedCarouselSection.providerId}
                            providerMark={expandedCarouselSection.providerMark}
                            avatarUrl={expandedCarouselSection.providerAvatarUrl}
                            size="sm"
                        />
                        <span className="truncate">
                            {formatStreamingSectionHeading(expandedCarouselSection.providerLabel, expandedCarouselSection.title)}
                        </span>
                        {displayCount > 0 && (
                            <span data-testid="android-section-count" className="android-section-count">
                                {displayCount}
                            </span>
                        )}
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                        {renderFeedActions(expandedCarouselSection)}
                        {renderOptionalFeedSignInButton(expandedCarouselSection)}
                    </div>
                </div>

                <div
                    ref={setVirtualContainerEl}
                    data-testid="android-carousel-expanded-body"
                    data-section-id={expandedCarouselSection.id}
                    className="android-scroll flex min-h-0 flex-1 flex-col overflow-hidden pt-5"
                >
                    <List
                        className="flex-1"
                        rowComponent={StreamingVirtualListRow}
                        rowCount={virtualRows.length}
                        rowHeight={getRowHeight}
                        rowProps={virtualRowProps}
                        overscanCount={4}
                        onRowsRendered={handleRowsRendered}
                    />
                </div>
            </div>
        );
    }

    // Scheme 3 Overview: multi-source horizontal preview rows with "All N ›" buttons.
    return (
        <div
            data-testid="android-streaming-sections"
            data-layout-mode="carousel"
            className="android-scroll flex-1 overflow-y-auto pt-1"
            style={{ ...GUTTER_STYLE, paddingBottom: scrollBottomPadding }}
        >
            <div className="space-y-9">
                {sections.map(section => {
                    const previewItems = section.items.slice(0, CAROUSEL_PREVIEW_LIMIT);
                    const showRow = !section.needsSignIn
                        && !(section.isLoading && section.items.length === 0)
                        && !(section.error && section.items.length === 0)
                        && section.items.length > 0;

                    return (
                        <section
                            key={section.id}
                            data-testid={`android-source-section-${section.providerId}`}
                            data-section-id={section.id}
                            className="space-y-3.5"
                        >
                            {renderSectionHead(section, { viewAll: true })}

                            {showRow ? (
                                <div
                                    data-testid={`android-carousel-row-${section.id}`}
                                    className="android-carousel-row flex gap-4 pb-1 snap-x snap-mandatory"
                                    style={{
                                        marginLeft: 'calc(-1 * var(--android-gutter))',
                                        marginRight: 'calc(-1 * var(--android-gutter))',
                                        paddingLeft: 'var(--android-gutter)',
                                        paddingRight: 'var(--android-gutter)',
                                    }}
                                >
                                    {previewItems.map((item, idx) => {
                                        const isSelected = selectedCollection !== null
                                            && selectedCollection.id === item.collection.id
                                            && selectedCollection.type === item.collection.type
                                            && selectedCollection.providerId === item.providerId;
                                        return (
                                            <AndroidStreamingCard
                                                key={`${item.providerId}:${item.collection.type}:${item.collection.id}:${idx}`}
                                                item={item}
                                                isSelected={isSelected}
                                                showSourceBadge={showSourceBadges}
                                                onSelect={onSelectCollection}
                                                className="w-[158px] shrink-0 snap-start sm:w-[204px] lg:w-[216px]"
                                            />
                                        );
                                    })}
                                </div>
                            ) : renderSectionStatusOrGrid(section, singleScrollRef)}
                        </section>
                    );
                })}
            </div>
        </div>
    );
};
