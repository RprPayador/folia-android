import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    ArrowLeft,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Disc3,
    Globe,
    KeyRound,
    Loader2,
    LogIn,
    QrCode,
    RefreshCw,
} from 'lucide-react';
import type { OnlineProviderId, ProviderCollection } from '../../types/onlineMusic';
import { omni } from '../../services/onlineMusic/omni';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import { AndroidGalleryCard } from './AndroidGalleryCard';
import type { AndroidStreamingMultiSourceLayout } from './androidUiStore';
import type { StreamingCardItem, StreamingSectionBlock } from './useAndroidStreamingFeeds';

// Multi-source Streaming section renderer supporting Scheme 1 (docked accordion), Scheme 3 (horizontal preview rows + full-grid drill-down), and auto-pagination.
// 画法与 Bravais 海报视图同源：颜色全取自 .android-touch-home 的主题变量，卡片是画廊卡片（AndroidGalleryCard），
// 手风琴停靠栏 / 横滑预览的标题区只有发丝线与排版，没有圆角盒子。

const CAROUSEL_PREVIEW_LIMIT = 24;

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
 * Aggregates multi-source sections by `providerId` so Scheme 1 docked accordion bars never exceed
 * one bar per selected platform (e.g., at most NetEase / Bandcamp / SoundCloud = 3 bars total).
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
    if (group.sections.length === 1) {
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
    mode,
}: {
    hasMiniPlayer: boolean;
    useLeftRail: boolean;
    mode: 'docked' | 'scroll';
}): string => {
    if (mode === 'docked') {
        if (useLeftRail) {
            return hasMiniPlayer
                ? 'calc(var(--folia-safe-bottom) + 96px)'
                : 'calc(var(--folia-safe-bottom) + 16px)';
        }
        return hasMiniPlayer
            ? 'calc(var(--folia-safe-bottom) + 160px)'
            : 'calc(var(--folia-safe-bottom) + 82px)';
    }
    if (useLeftRail) {
        return hasMiniPlayer
            ? 'calc(var(--folia-safe-bottom) + 104px)'
            : 'calc(var(--folia-safe-bottom) + 28px)';
    }
    return hasMiniPlayer
        ? 'calc(var(--folia-safe-bottom) + 168px)'
        : 'calc(var(--folia-safe-bottom) + 88px)';
};

interface StreamingCardProps {
    item: StreamingCardItem;
    isSelected: boolean;
    showSourceBadge: boolean;
    onSelect: (collection: ProviderCollection) => void;
    className?: string;
}

const AndroidStreamingCard = React.memo(function AndroidStreamingCard({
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

    return (
        <AndroidGalleryCard
            testId="android-collection-card"
            className={className}
            title={collection.name}
            {...(collection.coverUrl ? { coverUrl: collection.coverUrl } : {})}
            eyebrowColor={showSourceBadge ? providerMark.color : undefined}
            {...(eyebrowLabel ? { eyebrowLabel } : {})}
            {...(tracksCountLabel ? { countLabel: tracksCountLabel } : {})}
            {...(secondaryLine ? { subtitle: secondaryLine } : {})}
            isSelected={isSelected}
            fallbackIcon={<Disc3 size={34} />}
            dataAttributes={{ 'data-source-id': item.providerId, 'data-collection-group': groupTag ?? 'album' }}
            onSelect={() => onSelect(collection)}
        />
    );
});

interface SectionPaginationFooterProps {
    section: StreamingSectionBlock;
    scrollRootRef: React.RefObject<HTMLDivElement | null>;
    onLoadMoreSection: (section: StreamingSectionBlock) => void;
}

/** Auto-loads the next page when scrolled near the bottom and provides a manual fallback button. */
const SectionPaginationFooter: React.FC<SectionPaginationFooterProps> = ({
    section,
    scrollRootRef,
    onLoadMoreSection,
}) => {
    const { t } = useTranslation();
    const sentinelRef = useRef<HTMLDivElement | null>(null);
    const hasMore = Boolean(section.hasMore || section.moreCursor);
    const displayTotal = resolveSectionDisplayCount(section);
    const loadedCount = section.items.length;

    useEffect(() => {
        if (!hasMore || section.isLoadingMore || section.isLoading) return;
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
    }, [hasMore, onLoadMoreSection, scrollRootRef, section]);

    if (!hasMore) return null;

    const buttonLabel = displayTotal > loadedCount
        ? t('android.streaming.loadMoreProgress', { loaded: loadedCount, total: displayTotal })
        : t('android.streaming.loadMore');

    return (
        <div className="flex flex-col items-center pt-5 pb-1">
            <div ref={sentinelRef} aria-hidden="true" className="h-1 w-full" />
            <button
                type="button"
                data-testid="android-load-more-btn"
                data-section-id={section.id}
                disabled={section.isLoadingMore}
                onClick={() => onLoadMoreSection(section)}
                className="android-chrome-button tabular-nums"
            >
                {section.isLoadingMore && <Loader2 size={15} className="animate-spin" />}
                <span>{buttonLabel}</span>
            </button>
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

/** 平台级停靠栏：头像 + 平台名 + 大号数量 + 展开记号；展开的那一条是 8% 的柔和色块，其余只有发丝线。 */
const AccordionHeaderBar: React.FC<AccordionHeaderBarProps> = ({
    group,
    expanded,
    onToggle,
}) => {
    const heading = formatProviderAccordionHeading(group);

    return (
        <button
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
            {!group.needsSignIn && group.totalCount > 0 && (
                <span data-testid="android-section-count" className="android-accordion-count">
                    {group.totalCount}
                </span>
            )}
            <span className="flex shrink-0 items-center opacity-75" aria-hidden="true">
                {expanded ? <ChevronDown size={16} /> : <ChevronLeft size={16} />}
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
    onSelectCollection: (collection: ProviderCollection) => void;
    onTriggerWebLogin: (providerId: OnlineProviderId) => void;
    onTriggerQrLogin: (providerId: OnlineProviderId, anchor?: HTMLElement | null) => void;
    onTriggerCookieLogin: (providerId: OnlineProviderId) => void;
    onRefresh: () => void;
    onLoadMoreExplore?: (providerId: OnlineProviderId, sectionId: string, cursor: string) => void;
    onLoadMoreAlbums?: (providerId: OnlineProviderId) => void;
}

/** 左右留白跟着触控曲库视图的 gutter 走（手机 16px、平板 28px）。 */
const GUTTER_STYLE: React.CSSProperties = {
    paddingLeft: 'var(--android-gutter)',
    paddingRight: 'var(--android-gutter)',
};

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
    onSelectCollection,
    onTriggerWebLogin,
    onTriggerQrLogin,
    onTriggerCookieLogin,
    onRefresh,
    onLoadMoreExplore,
    onLoadMoreAlbums,
}) => {
    const { t } = useTranslation();
    const [requestedAccordionId, setRequestedAccordionId] = useState<string | null | undefined>(undefined);
    const accordionScrollRef = useRef<HTMLDivElement | null>(null);
    const singleScrollRef = useRef<HTMLDivElement | null>(null);
    const carouselExpandedScrollRef = useRef<HTMLDivElement | null>(null);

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

    // Scroll back to top smoothly when switching active accordion platform.
    useEffect(() => {
        if (accordionScrollRef.current) {
            accordionScrollRef.current.scrollTop = 0;
        }
    }, [resolvedAccordionId]);

    const handleLoadMoreSection = useCallback((section: StreamingSectionBlock) => {
        if (section.isLoadingMore || section.isLoading) return;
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

        if (section.error && section.items.length === 0) {
            return (
                <div className="android-notice android-body-text flex items-center justify-between gap-3">
                    <span>{t('android.meta.loadFailed')}</span>
                    <button
                        type="button"
                        onClick={onRefresh}
                        className="android-chrome-button"
                    >
                        <RefreshCw size={14} />
                        <span>{t('android.actions.retry')}</span>
                    </button>
                </div>
            );
        }

        if (section.items.length === 0) {
            return (
                <div className="android-notice android-body-text">
                    {t('android.streaming.sectionEmpty', { provider: section.providerLabel })}
                </div>
            );
        }

        return (
            <>
                <div
                    className="android-gallery-grid"
                    style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                >
                    {section.items.map((item, idx) => {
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
                            />
                        );
                    })}
                </div>
                <SectionPaginationFooter
                    section={section}
                    scrollRootRef={scrollRootRef}
                    onLoadMoreSection={handleLoadMoreSection}
                />
            </>
        );
    };

    const renderOptionalFeedSignInButton = (section: StreamingSectionBlock) => {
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
    };

    /** 分区标题行：平台头像 + 标题 + 数量；右边是「全部 N ›」或登录入口。 */
    const renderSectionHead = (section: StreamingSectionBlock, options: { viewAll?: boolean } = {}) => {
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
        );
    };

    if (sections.length === 0) {
        return (
            <div className="android-body-text flex flex-1 flex-col items-center justify-center gap-3 px-6 py-20 text-center">
                <span>{t('android.streaming.noSourceSelected')}</span>
            </div>
        );
    }

    const scrollBottomPadding = computeStreamingBottomPadding({
        hasMiniPlayer,
        useLeftRail,
        mode: 'scroll',
    });

    // Single-section fast path: render full grid directly without redundant accordion bars or "All ›" detour.
    if (sections.length === 1) {
        const onlySection = sections[0];
        return (
            <div
                ref={singleScrollRef}
                data-testid="android-streaming-sections"
                data-layout-mode="single"
                className="android-scroll flex-1 overflow-y-auto pt-1"
                style={{ ...GUTTER_STYLE, paddingBottom: scrollBottomPadding }}
            >
                <section
                    data-testid={`android-source-section-${onlySection.providerId}`}
                    data-section-id={onlySection.id}
                    className="space-y-4"
                >
                    {renderSectionHead(onlySection)}
                    {renderSectionStatusOrGrid(onlySection, singleScrollRef)}
                </section>
            </div>
        );
    }

    // Scheme 1: Platform-Grouped Docked Accordion (at most 1 docked bar per selected platform;
    // sub-sections render cleanly inside the expanded platform's spacious flex-1 scroll area).
    if (layoutMode === 'accordion') {
        const expandedIndex = resolvedAccordionId
            ? providerGroups.findIndex(group => group.id === resolvedAccordionId)
            : -1;
        const topGroups = expandedIndex >= 0 ? providerGroups.slice(0, expandedIndex + 1) : providerGroups;
        const expandedGroup = expandedIndex >= 0 ? providerGroups[expandedIndex] : null;
        const bottomGroups = expandedIndex >= 0 ? providerGroups.slice(expandedIndex + 1) : [];

        return (
            <div
                data-testid="android-streaming-sections"
                data-layout-mode="accordion"
                className="flex min-h-0 flex-1 flex-col overflow-hidden pt-1"
                style={{
                    ...GUTTER_STYLE,
                    paddingBottom: computeStreamingBottomPadding({
                        hasMiniPlayer,
                        useLeftRail,
                        mode: 'docked',
                    }),
                }}
            >
                <div
                    data-testid="android-accordion-top-dock"
                    className="flex shrink-0 flex-col"
                >
                    {topGroups.map(group => (
                        <AccordionHeaderBar
                            key={group.providerId}
                            group={group}
                            expanded={expandedGroup?.providerId === group.providerId}
                            onToggle={handleToggleAccordion}
                        />
                    ))}
                </div>

                {expandedGroup ? (
                    <div
                        ref={accordionScrollRef}
                        data-testid="android-accordion-body"
                        data-provider-id={expandedGroup.providerId}
                        data-section-count={expandedGroup.sections.length}
                        className="android-scroll min-h-0 flex-1 overflow-y-auto py-5"
                    >
                        {!expandedGroup.signedIn && !expandedGroup.needsSignIn && expandedGroup.sections[0] && (
                            <div className="mb-3 flex justify-end">
                                {renderOptionalFeedSignInButton(expandedGroup.sections[0])}
                            </div>
                        )}
                        {expandedGroup.sections.length === 1 ? (
                            renderSectionStatusOrGrid(expandedGroup.sections[0], accordionScrollRef)
                        ) : (
                            <div className="space-y-8">
                                {expandedGroup.sections.map(subSection => {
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
                                                        style={{ backgroundColor: expandedGroup.providerMark.color }}
                                                        aria-hidden="true"
                                                    />
                                                    <h3 className="android-section-title text-[15px]">
                                                        {formatStreamingSubSectionTitle(expandedGroup.providerLabel, subSection.title)}
                                                    </h3>
                                                </div>
                                                {!subSection.needsSignIn && subCount > 0 && (
                                                    <span data-testid="android-subsection-count" className="android-section-count">
                                                        {subCount}
                                                    </span>
                                                )}
                                            </div>
                                            {renderSectionStatusOrGrid(subSection, accordionScrollRef)}
                                        </section>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="android-body-text flex flex-1 items-center justify-center px-4 text-center">
                        {t('android.streaming.accordionCollapsedHint')}
                    </div>
                )}

                {bottomGroups.length > 0 && (
                    <div
                        data-testid="android-accordion-bottom-dock"
                        className="flex shrink-0 flex-col"
                    >
                        {bottomGroups.map(group => (
                            <AccordionHeaderBar
                                key={group.providerId}
                                group={group}
                                expanded={false}
                                onToggle={handleToggleAccordion}
                            />
                        ))}
                    </div>
                )}
            </div>
        );
    }

    // Scheme 3 Expanded Sub-View: full multi-column vertical grid with sticky back bar & infinite pagination.
    if (expandedCarouselSection) {
        const displayCount = resolveSectionDisplayCount(expandedCarouselSection);
        return (
            <div
                data-testid="android-streaming-sections"
                data-layout-mode="carousel-expanded"
                className="flex min-h-0 flex-1 flex-col overflow-hidden"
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
                    {renderOptionalFeedSignInButton(expandedCarouselSection)}
                </div>

                <div
                    ref={carouselExpandedScrollRef}
                    data-testid="android-carousel-expanded-body"
                    data-section-id={expandedCarouselSection.id}
                    className="android-scroll min-h-0 flex-1 overflow-y-auto pt-5"
                    style={{ ...GUTTER_STYLE, paddingBottom: scrollBottomPadding }}
                >
                    {renderSectionStatusOrGrid(expandedCarouselSection, carouselExpandedScrollRef)}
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
