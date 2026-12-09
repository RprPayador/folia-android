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
import type { AndroidStreamingMultiSourceLayout } from './androidUiStore';
import type { StreamingCardItem, StreamingSectionBlock } from './useAndroidStreamingFeeds';

// Multi-source Streaming section renderer supporting Scheme 1 (docked accordion), Scheme 3 (horizontal preview rows + full-grid drill-down), and auto-pagination.

export interface AndroidSectionThemeTokens {
    isDaylight: boolean;
    cardTheme: string;
    activeCardTheme: string;
    primaryBtnTheme: string;
    subtleText: string;
}

const CARD_COVER_PX = 256;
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
    theme: AndroidSectionThemeTokens;
    onSelect: (collection: ProviderCollection) => void;
    className?: string;
}

const AndroidStreamingCard = React.memo(function AndroidStreamingCard({
    item,
    isSelected,
    showSourceBadge,
    theme,
    onSelect,
    className = '',
}: StreamingCardProps) {
    const { t } = useTranslation();
    const { collection, providerLabel, providerMark, subtitle, groupTag } = item;
    const coverSrc = collection.coverUrl ? getSizedCoverUrl(collection.coverUrl, CARD_COVER_PX) : '';
    const tracksCountLabel = collection.trackCount !== undefined && collection.trackCount > 0
        ? t('android.meta.tracksCount', { count: collection.trackCount })
        : null;
    const typeLabel = resolveTypeBadgeLabel(groupTag, t);
    const artistLine = collection.artists?.map(artist => artist.name).filter(Boolean).join(', ') || '';
    const secondaryLine = subtitle && subtitle !== artistLine ? subtitle : artistLine;

    return (
        <button
            type="button"
            onClick={() => onSelect(collection)}
            data-testid="android-collection-card"
            data-source-id={item.providerId}
            data-collection-group={groupTag ?? 'album'}
            className={`android-card-item group flex flex-col overflow-hidden rounded-2xl border p-2.5 text-left transition-transform duration-120 active:scale-[0.97] ${
                isSelected ? theme.activeCardTheme : theme.cardTheme
            } ${className}`}
        >
            <div className="relative aspect-square w-full shrink-0 overflow-hidden rounded-xl bg-white/5">
                {coverSrc ? (
                    <img
                        src={coverSrc}
                        alt={collection.name}
                        loading="lazy"
                        decoding="async"
                        className="android-card-cover h-full w-full object-cover"
                    />
                ) : (
                    <div className="flex h-full w-full items-center justify-center opacity-30">
                        <Disc3 size={34} />
                    </div>
                )}

                {showSourceBadge && (
                    <span
                        data-testid="android-card-source-badge"
                        className="absolute left-2 top-2 inline-flex max-w-[82%] items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white"
                    >
                        <span
                            className="inline-block h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: providerMark.color }}
                            aria-hidden="true"
                        />
                        <span className="truncate">{providerLabel}</span>
                    </span>
                )}

                <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-1.5">
                    {typeLabel ? (
                        <span className="rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white">
                            {typeLabel}
                        </span>
                    ) : <span />}
                    {tracksCountLabel && (
                        <span className="rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white">
                            {tracksCountLabel}
                        </span>
                    )}
                </div>
            </div>

            <div className="mt-2.5 line-clamp-2 text-sm font-semibold leading-snug sm:text-[15px]">
                {collection.name}
            </div>
            {artistLine && secondaryLine !== artistLine && (
                <div className={`mt-0.5 truncate text-xs font-medium ${theme.subtleText}`}>
                    {artistLine}
                </div>
            )}
            {secondaryLine && (
                <div className={`mt-1 line-clamp-2 text-xs leading-snug ${theme.subtleText}`}>
                    {secondaryLine}
                </div>
            )}
        </button>
    );
});

interface SectionPaginationFooterProps {
    section: StreamingSectionBlock;
    scrollRootRef: React.RefObject<HTMLDivElement | null>;
    theme: AndroidSectionThemeTokens;
    onLoadMoreSection: (section: StreamingSectionBlock) => void;
}

/** Auto-loads the next page when scrolled near the bottom and provides a manual fallback button. */
const SectionPaginationFooter: React.FC<SectionPaginationFooterProps> = ({
    section,
    scrollRootRef,
    theme,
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
        <div className="flex flex-col items-center pt-4 pb-1">
            <div ref={sentinelRef} aria-hidden="true" className="h-1 w-full" />
            <button
                type="button"
                data-testid="android-load-more-btn"
                data-section-id={section.id}
                disabled={section.isLoadingMore}
                onClick={() => onLoadMoreSection(section)}
                className={`android-touch-target inline-flex items-center gap-2 rounded-full border px-5 text-xs font-semibold tabular-nums transition-transform active:scale-95 disabled:opacity-60 sm:text-sm ${theme.cardTheme}`}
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
    isDaylight: boolean;
    size?: 'sm' | 'md';
}

/** Renders the signed-in user's avatar with a subtle platform corner dot, falling back to the platform letter square. */
const StreamingProviderBadge: React.FC<StreamingProviderBadgeProps> = ({
    providerId,
    providerMark,
    avatarUrl,
    isDaylight,
    size = 'md',
}) => {
    const [failedSrc, setFailedSrc] = useState<string | null>(null);
    const resolvedSrc = resolveStreamingProviderAvatarSrc(avatarUrl);
    const showAvatar = Boolean(resolvedSrc) && failedSrc !== resolvedSrc;
    const isSmall = size === 'sm';

    if (showAvatar) {
        return (
            <span
                data-testid={`android-header-avatar-${providerId}`}
                data-avatar-kind="image"
                className={`relative flex shrink-0 ${isSmall ? 'h-5 w-5' : 'h-[26px] w-[26px]'}`}
                aria-hidden="true"
            >
                <img
                    src={resolvedSrc}
                    alt=""
                    decoding="async"
                    onError={() => setFailedSrc(resolvedSrc)}
                    className={`h-full w-full rounded-full object-cover ${
                        isDaylight ? 'ring-1 ring-black/10' : 'ring-1 ring-white/15'
                    }`}
                />
                <span
                    className={`absolute -bottom-0.5 -right-0.5 rounded-full ring-[1.5px] ${
                        isSmall ? 'h-2 w-2' : 'h-2.5 w-2.5'
                    } ${isDaylight ? 'ring-white' : 'ring-[#141418]'}`}
                    style={{ backgroundColor: providerMark.color }}
                />
            </span>
        );
    }

    return (
        <span
            data-testid={`android-header-avatar-${providerId}`}
            data-avatar-kind="fallback"
            className={`flex shrink-0 items-center justify-center font-bold text-white ${
                isSmall ? 'h-5 w-5 rounded-[6px] text-[11px]' : 'h-6 w-6 rounded-[7px] text-xs'
            }`}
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
    theme: AndroidSectionThemeTokens;
    onToggle: (providerId: OnlineProviderId) => void;
}

const AccordionHeaderBar: React.FC<AccordionHeaderBarProps> = ({
    group,
    expanded,
    theme,
    onToggle,
}) => {
    const heading = formatProviderAccordionHeading(group);
    const barTheme = theme.isDaylight
        ? (expanded
            ? 'border-black/14 bg-white text-zinc-950 shadow-xs'
            : 'border-black/8 bg-white/90 text-zinc-800 active:bg-zinc-100')
        : (expanded
            ? 'border-white/[0.12] bg-[#18181d] text-white'
            : 'border-white/[0.08] bg-[#141418]/96 text-[#e4e4e7] active:bg-white/[0.09]');
    const badgeTheme = theme.isDaylight
        ? 'bg-black/[0.06] text-zinc-600'
        : 'bg-white/[0.09] text-zinc-300';

    return (
        <button
            type="button"
            data-testid={`android-accordion-header-${group.providerId}`}
            data-provider-id={group.providerId}
            data-section-count={group.sections.length}
            data-expanded={expanded ? 'true' : 'false'}
            aria-expanded={expanded}
            onClick={() => onToggle(group.providerId)}
            className={`flex min-h-[44px] w-full shrink-0 items-center justify-between gap-2.5 rounded-[14px] border px-3.5 py-2 text-left transition-colors ${barTheme}`}
        >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <StreamingProviderBadge
                    providerId={group.providerId}
                    providerMark={group.providerMark}
                    avatarUrl={group.providerAvatarUrl}
                    isDaylight={theme.isDaylight}
                />
                <span className="truncate text-[14px] font-semibold tracking-tight sm:text-[15px]">
                    {heading}
                </span>
                {!group.needsSignIn && group.totalCount > 0 && (
                    <span
                        data-testid="android-section-count"
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${badgeTheme}`}
                    >
                        {group.totalCount}
                    </span>
                )}
            </div>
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
    theme: AndroidSectionThemeTokens;
    onSelectCollection: (collection: ProviderCollection) => void;
    onTriggerWebLogin: (providerId: OnlineProviderId) => void;
    onTriggerQrLogin: (providerId: OnlineProviderId, anchor?: HTMLElement | null) => void;
    onTriggerCookieLogin: (providerId: OnlineProviderId) => void;
    onRefresh: () => void;
    onLoadMoreExplore?: (providerId: OnlineProviderId, sectionId: string, cursor: string) => void;
    onLoadMoreAlbums?: (providerId: OnlineProviderId) => void;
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
    theme,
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
                <div className={`flex flex-wrap items-center justify-between gap-4 rounded-2xl border px-5 py-5 ${theme.cardTheme}`}>
                    <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold sm:text-[15px]">
                            {t('android.streaming.sectionSignInTitle', { provider: section.providerLabel })}
                        </div>
                        <p className={`mt-1 text-xs leading-relaxed sm:text-sm ${theme.subtleText}`}>
                            {t('android.streaming.sectionSignInHint', { provider: section.providerLabel })}
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        {usesWebLogin ? (
                            <button
                                type="button"
                                data-testid={`android-signin-web-${section.providerId}`}
                                onClick={() => onTriggerWebLogin(section.providerId)}
                                className={`android-touch-target inline-flex items-center gap-2 rounded-2xl px-4 text-xs font-semibold sm:text-sm ${theme.primaryBtnTheme}`}
                            >
                                <Globe size={16} />
                                <span>{t('android.actions.webLogin')}</span>
                            </button>
                        ) : (
                            <button
                                type="button"
                                data-testid="android-qr-login-btn"
                                onClick={event => onTriggerQrLogin(section.providerId, event.currentTarget)}
                                className={`android-touch-target inline-flex items-center gap-2 rounded-2xl px-4 text-xs font-semibold sm:text-sm ${theme.primaryBtnTheme}`}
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
                                className={`android-touch-target inline-flex items-center gap-2 rounded-2xl border px-4 text-xs font-semibold sm:text-sm ${theme.cardTheme}`}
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
                <div className={`flex items-center gap-2.5 rounded-2xl border px-5 py-8 text-sm ${theme.cardTheme} ${theme.subtleText}`}>
                    <Loader2 size={18} className="animate-spin" />
                    <span>{t('android.meta.loadingTracks')}</span>
                </div>
            );
        }

        if (section.error && section.items.length === 0) {
            return (
                <div className={`flex items-center justify-between gap-3 rounded-2xl border px-5 py-5 text-sm ${theme.cardTheme} ${theme.subtleText}`}>
                    <span>{t('android.meta.loadFailed')}</span>
                    <button
                        type="button"
                        onClick={onRefresh}
                        className={`android-touch-target inline-flex items-center gap-1.5 rounded-full border px-4 text-xs font-medium ${theme.cardTheme}`}
                    >
                        <RefreshCw size={14} />
                        <span>{t('android.actions.retry')}</span>
                    </button>
                </div>
            );
        }

        if (section.items.length === 0) {
            return (
                <div className={`rounded-2xl border px-5 py-6 text-sm ${theme.cardTheme} ${theme.subtleText}`}>
                    {t('android.streaming.sectionEmpty', { provider: section.providerLabel })}
                </div>
            );
        }

        return (
            <>
                <div
                    className="grid gap-3.5 sm:gap-4"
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
                                theme={theme}
                                onSelect={onSelectCollection}
                            />
                        );
                    })}
                </div>
                <SectionPaginationFooter
                    section={section}
                    scrollRootRef={scrollRootRef}
                    theme={theme}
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
                className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-transform active:scale-95 ${theme.cardTheme}`}
            >
                <Globe size={13} />
                <span>{t('android.streaming.signInForFeed')}</span>
            </button>
        ) : (
            <button
                type="button"
                onClick={event => onTriggerQrLogin(section.providerId, event.currentTarget)}
                className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-transform active:scale-95 ${theme.cardTheme}`}
            >
                <LogIn size={13} />
                <span>{t('android.actions.signInRequired')}</span>
            </button>
        );
    };

    if (sections.length === 0) {
        return (
            <div className={`flex flex-1 flex-col items-center justify-center gap-3 px-6 py-20 text-center text-sm ${theme.subtleText}`}>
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
        const displayCount = resolveSectionDisplayCount(onlySection);
        return (
            <div
                ref={singleScrollRef}
                data-testid="android-streaming-sections"
                data-layout-mode="single"
                className="android-scroll flex-1 overflow-y-auto px-4 pt-1 sm:px-7"
                style={{ paddingBottom: scrollBottomPadding }}
            >
                <section
                    data-testid={`android-source-section-${onlySection.providerId}`}
                    data-section-id={onlySection.id}
                    className="space-y-3"
                >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                            <StreamingProviderBadge
                                providerId={onlySection.providerId}
                                providerMark={onlySection.providerMark}
                                avatarUrl={onlySection.providerAvatarUrl}
                                isDaylight={theme.isDaylight}
                            />
                            <h2 className="truncate text-base font-bold tracking-tight sm:text-lg">
                                {formatStreamingSectionHeading(onlySection.providerLabel, onlySection.title)}
                            </h2>
                            {!onlySection.needsSignIn && displayCount > 0 && (
                                <span
                                    data-testid="android-section-count"
                                    className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium tabular-nums ${
                                        theme.isDaylight ? 'bg-black/6 text-zinc-600' : 'bg-white/8 text-zinc-300'
                                    }`}
                                >
                                    {displayCount}
                                </span>
                            )}
                        </div>
                        {renderOptionalFeedSignInButton(onlySection)}
                    </div>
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
        const subBadgeTheme = theme.isDaylight
            ? 'bg-black/[0.06] text-zinc-600'
            : 'bg-white/[0.09] text-zinc-300';

        return (
            <div
                data-testid="android-streaming-sections"
                data-layout-mode="accordion"
                className="flex min-h-0 flex-1 flex-col overflow-hidden px-4 pt-1 sm:px-7"
                style={{
                    paddingBottom: computeStreamingBottomPadding({
                        hasMiniPlayer,
                        useLeftRail,
                        mode: 'docked',
                    }),
                }}
            >
                <div
                    data-testid="android-accordion-top-dock"
                    className="flex shrink-0 flex-col gap-1.5"
                >
                    {topGroups.map(group => (
                        <AccordionHeaderBar
                            key={group.providerId}
                            group={group}
                            expanded={expandedGroup?.providerId === group.providerId}
                            theme={theme}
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
                        className="android-scroll min-h-0 flex-1 overflow-y-auto py-2.5"
                    >
                        {!expandedGroup.signedIn && !expandedGroup.needsSignIn && expandedGroup.sections[0] && (
                            <div className="mb-2.5 flex justify-end">
                                {renderOptionalFeedSignInButton(expandedGroup.sections[0])}
                            </div>
                        )}
                        {expandedGroup.sections.length === 1 ? (
                            renderSectionStatusOrGrid(expandedGroup.sections[0], accordionScrollRef)
                        ) : (
                            <div className="space-y-5">
                                {expandedGroup.sections.map(subSection => {
                                    const subCount = resolveSectionDisplayCount(subSection);
                                    return (
                                        <section
                                            key={subSection.id}
                                            data-testid={`android-accordion-subsection-${subSection.id}`}
                                            data-section-id={subSection.id}
                                            data-provider-id={subSection.providerId}
                                            className="space-y-2.5"
                                        >
                                            <div className="flex items-center justify-between gap-2">
                                                <div className="flex min-w-0 items-center gap-2">
                                                    <span
                                                        className="inline-block h-3.5 w-1 shrink-0 rounded-full"
                                                        style={{ backgroundColor: expandedGroup.providerMark.color }}
                                                        aria-hidden="true"
                                                    />
                                                    <h3 className="truncate text-[13px] font-semibold tracking-tight sm:text-sm">
                                                        {formatStreamingSubSectionTitle(expandedGroup.providerLabel, subSection.title)}
                                                    </h3>
                                                    {!subSection.needsSignIn && subCount > 0 && (
                                                        <span
                                                            data-testid="android-subsection-count"
                                                            className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${subBadgeTheme}`}
                                                        >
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
                ) : (
                    <div className={`flex flex-1 items-center justify-center px-4 text-center text-xs sm:text-sm ${theme.subtleText}`}>
                        {t('android.streaming.accordionCollapsedHint')}
                    </div>
                )}

                {bottomGroups.length > 0 && (
                    <div
                        data-testid="android-accordion-bottom-dock"
                        className="flex shrink-0 flex-col gap-1.5 pt-1.5"
                    >
                        {bottomGroups.map(group => (
                            <AccordionHeaderBar
                                key={group.providerId}
                                group={group}
                                expanded={false}
                                theme={theme}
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
                    className={`flex shrink-0 items-center justify-between gap-2.5 border-b px-4 py-2 sm:px-7 ${
                        theme.isDaylight ? 'border-black/8' : 'border-white/8'
                    }`}
                >
                    <button
                        type="button"
                        data-testid="android-carousel-back-btn"
                        onClick={() => onExpandedCarouselSectionChange(null)}
                        className="inline-flex min-h-[38px] min-w-0 items-center gap-2 rounded-full pr-2 text-left transition-opacity active:opacity-70"
                    >
                        <ArrowLeft size={17} className="shrink-0" />
                        <span className="shrink-0 text-sm font-semibold">
                            {t('android.streaming.carouselBack')}
                        </span>
                        <span className="opacity-35" aria-hidden="true">·</span>
                        <StreamingProviderBadge
                            providerId={expandedCarouselSection.providerId}
                            providerMark={expandedCarouselSection.providerMark}
                            avatarUrl={expandedCarouselSection.providerAvatarUrl}
                            isDaylight={theme.isDaylight}
                            size="sm"
                        />
                        <span className="truncate text-sm font-bold tracking-tight sm:text-base">
                            {formatStreamingSectionHeading(expandedCarouselSection.providerLabel, expandedCarouselSection.title)}
                        </span>
                        {displayCount > 0 && (
                            <span
                                data-testid="android-section-count"
                                className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium tabular-nums ${
                                    theme.isDaylight ? 'bg-black/6 text-zinc-600' : 'bg-white/10 text-zinc-300'
                                }`}
                            >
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
                    className="android-scroll min-h-0 flex-1 overflow-y-auto px-4 pt-3 sm:px-7"
                    style={{ paddingBottom: scrollBottomPadding }}
                >
                    {renderSectionStatusOrGrid(expandedCarouselSection, carouselExpandedScrollRef)}
                </div>
            </div>
        );
    }

    // Scheme 3 Overview: multi-source horizontal preview rows with "All N ›" pill buttons.
    const viewAllPillTheme = theme.isDaylight
        ? 'border-black/10 bg-black/[0.04] text-zinc-700 hover:bg-black/[0.08]'
        : 'border-white/[0.11] bg-white/[0.06] text-zinc-200 hover:bg-white/[0.11]';

    return (
        <div
            data-testid="android-streaming-sections"
            data-layout-mode="carousel"
            className="android-scroll flex-1 overflow-y-auto px-4 pt-1 sm:px-7"
            style={{ paddingBottom: scrollBottomPadding }}
        >
            <div className="space-y-6">
                {sections.map(section => {
                    const displayCount = resolveSectionDisplayCount(section);
                    const previewItems = section.items.slice(0, CAROUSEL_PREVIEW_LIMIT);
                    const showViewAll = !section.needsSignIn && (section.items.length > 0 || displayCount > 0);

                    return (
                        <section
                            key={section.id}
                            data-testid={`android-source-section-${section.providerId}`}
                            data-section-id={section.id}
                            className="space-y-3"
                        >
                            <div className="flex items-center justify-between gap-2.5">
                                <div className="flex min-w-0 items-center gap-2.5">
                                    <StreamingProviderBadge
                                        providerId={section.providerId}
                                        providerMark={section.providerMark}
                                        avatarUrl={section.providerAvatarUrl}
                                        isDaylight={theme.isDaylight}
                                    />
                                    <h2 className="truncate text-[15px] font-bold tracking-tight sm:text-[17px]">
                                        {formatStreamingSectionHeading(section.providerLabel, section.title)}
                                    </h2>
                                </div>

                                <div className="flex shrink-0 items-center gap-2">
                                    {showViewAll ? (
                                        <button
                                            type="button"
                                            data-testid="android-carousel-all-btn"
                                            data-section-id={section.id}
                                            onClick={() => onExpandedCarouselSectionChange(section.id)}
                                            className={`inline-flex min-h-[30px] shrink-0 items-center gap-0.5 rounded-full border px-3 py-1 text-xs font-medium tabular-nums transition-colors active:scale-95 ${viewAllPillTheme}`}
                                        >
                                            <span>{t('android.streaming.viewAllCount', { count: displayCount })}</span>
                                            <ChevronRight size={13} />
                                        </button>
                                    ) : renderOptionalFeedSignInButton(section)}
                                </div>
                            </div>

                            {section.needsSignIn || (section.isLoading && section.items.length === 0) || (section.error && section.items.length === 0) || section.items.length === 0 ? (
                                renderSectionStatusOrGrid(section, singleScrollRef)
                            ) : (
                                <div
                                    data-testid={`android-carousel-row-${section.id}`}
                                    className="android-carousel-row -mx-4 flex gap-3 overflow-x-auto px-4 pb-1 snap-x snap-mandatory sm:-mx-7 sm:gap-3.5 sm:px-7"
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
                                                theme={theme}
                                                onSelect={onSelectCollection}
                                                className="w-[164px] shrink-0 snap-start sm:w-[212px] lg:w-[224px]"
                                            />
                                        );
                                    })}
                                </div>
                            )}
                        </section>
                    );
                })}
            </div>
        </div>
    );
};
