import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { List } from 'react-window';
import {
    ArrowLeft,
    ChevronDown,
    ChevronRight,
    Globe,
    KeyRound,
    Loader2,
    LogIn,
    ListVideo,
    QrCode,
    RefreshCw,
} from 'lucide-react';
import type { SongResult } from '../../types';
import type { OnlineProviderId, ProviderCollection } from '../../types/onlineMusic';
import { omni } from '../../services/onlineMusic/omni';
import { getPlaybackSongKey } from '../../utils/appPlaybackGuards';
import type { AndroidStreamingMultiSourceLayout } from './androidUiStore';
import { playBandcampFeedQueue } from './bandcampFeedQueue';
import { currentMusicFeedOwner, loadMoreMusicFeed, refreshMusicFeed, retryMusicFeed } from './useBandcampMusicFeed';
import type { StreamingSectionBlock } from './useAndroidStreamingFeeds';
import {
    computeGalleryGridGutter,
    computeStreamingBottomPaddingPx,
    useElementContentWidth,
    useMeasuredGalleryRowStride,
    useSafeAreaBottomPx,
} from './androidVirtualLayout';
import {
    CAROUSEL_PREVIEW_LIMIT,
    computeStreamingBottomPadding,
    formatStreamingSectionHeading,
    formatStreamingSubSectionTitle,
    groupStreamingSectionsByProvider,
    isBandcampMusicFeedSection,
    isManualPaginationSection,
    isMusicSubsection,
    isProviderFeedSection,
    PAGINATION_LOOKAHEAD_ROWS,
    resolveAccordionExpandedId,
    resolveExpandedCarouselSection,
    resolveSectionDisplayCount,
    shouldShowSectionCardSourceBadge,
    toggleAccordionSectionId,
} from './streamingSectionModels';
import {
    AccordionHeaderBar,
    AndroidStreamingCard,
    FeedSongList,
    SectionPaginationFooter,
    StreamingProviderBadge,
    WindowedSectionGrid,
} from './StreamingSectionCards';
import {
    buildSectionContentVirtualRows,
    GUTTER_STYLE,
    StreamingVirtualListRow,
    type StreamingVirtualRow,
    type VirtualStreamingRowProps,
} from './StreamingVirtualRows';

// Multi-source Streaming section renderer supporting Scheme 1 (unified-scroll accordion), Scheme 3 (horizontal preview rows + full-grid drill-down), and auto-pagination.
// 画法与 Bravais 海报视图同源：颜色全取自 .android-touch-home 的主题变量，卡片是画廊卡片（AndroidGalleryCard），
// 手风琴平台栏 / 横滑预览的标题区只有发丝线与排版，没有圆角盒子。

export {
    computeStreamingBottomPadding,
    formatProviderAccordionHeading,
    formatStreamingSectionHeading,
    formatStreamingSubSectionTitle,
    groupStreamingSectionsByProvider,
    isBandcampMusicFeedSection,
    isManualPaginationSection,
    isProviderFeedSection,
    resolveAccordionExpandedId,
    resolveExpandedCarouselSection,
    resolveSectionDisplayCount,
    resolveStreamingProviderAvatarSrc,
    shouldShowSectionCardSourceBadge,
    toggleAccordionSectionId,
    type StreamingProviderAccordionGroup,
} from './streamingSectionModels';
export { AndroidStreamingCard, FeedTrackRow } from './StreamingSectionCards';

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
    panelProps?: React.HTMLAttributes<HTMLDivElement>;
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
    panelProps,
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
    const [singleScrollEl, setSingleScrollEl] = useState<HTMLDivElement | null>(null);
    const setSingleScrollNode = useCallback((node: HTMLDivElement | null) => {
        singleScrollRef.current = node;
        setSingleScrollEl(node);
    }, []);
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
        () => `${resolvedAccordionId ?? ''}:${collapsed.size}:${accordionScrollEl ? 1 : 0}:${singleScrollEl ? 1 : 0}:${sections.map(s => `${s.id}:${s.items.length}:${s.songs?.length ?? 0}`).join(',')}`,
        [accordionScrollEl, collapsed.size, resolvedAccordionId, sections, singleScrollEl],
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
                            showSourceBadge={shouldShowSectionCardSourceBadge(section, showSourceBadges)}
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
        const showViewAllButton = Boolean(options.viewAll) && (displayCount > 0 || section.items.length > 0);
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
                    {!section.needsSignIn && displayCount > 0 && !showViewAllButton && (
                        <span data-testid="android-section-count" className="android-section-count">
                            {displayCount}
                        </span>
                    )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                    {renderFeedActions(section)}
                    {options.viewAll
                        ? showViewAllButton && (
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
            rows.push({
                kind: 'section-head',
                section: onlySection,
                height: 52,
                measureKey: `${onlySection.id}:section-head`,
            });
            rows.push(...buildSectionContentVirtualRows(
                onlySection,
                columns,
                gridInnerWidth,
                shouldShowSectionCardSourceBadge(onlySection, showSourceBadges),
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
                shouldShowSectionCardSourceBadge(expandedCarouselSection, showSourceBadges),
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
            if (isManualPaginationSection(section)) continue;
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
            <div
                {...panelProps}
                className="android-body-text flex flex-1 flex-col items-center justify-center gap-3 px-6 py-20 text-center"
            >
                <span>{t('android.streaming.noSourceSelected')}</span>
            </div>
        );
    }

    // Single-section fast path: render virtualized full grid directly without redundant accordion bars or "All ›" detour.
    if (isSingleMode) {
        const onlySection = sections[0];
        return (
            <div
                {...panelProps}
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
                {...panelProps}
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
                {...panelProps}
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
            {...panelProps}
            ref={setSingleScrollNode}
            data-testid="android-streaming-sections"
            data-layout-mode="carousel"
            className="android-scroll flex-1 overflow-y-auto pt-1"
            style={{ ...GUTTER_STYLE, paddingBottom: scrollBottomPadding }}
        >
            <div className="space-y-9">
                {sections.map(section => {
                    const previewItems = section.items.slice(0, CAROUSEL_PREVIEW_LIMIT);
                    const showCardSourceBadge = shouldShowSectionCardSourceBadge(section, showSourceBadges);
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
                                                showSourceBadge={showCardSourceBadge}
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
