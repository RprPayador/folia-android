import type { OnlineProviderId } from '../../types/onlineMusic';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import { DISCOVER_SECTION, MUSIC_FEED_SECTION } from './useBandcampMusicFeed';
import type { StreamingCardItem, StreamingSectionBlock } from './useAndroidStreamingFeeds';

// Pure data models, grouping helpers, and formatting utilities for AndroidStreamingSectionList.

export const CAROUSEL_PREVIEW_LIMIT = 24;
export const TRACK_ROW_HEIGHT_PX = 66;
export const PAGINATION_LOOKAHEAD_ROWS = 4;

/** Maps a streaming card group tag to its localized badge label. */
export const resolveTypeBadgeLabel = (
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

/** Returns whether cards inside a section should repeat the provider name in their eyebrow badge. */
export const shouldShowSectionCardSourceBadge = (
    section: Pick<StreamingSectionBlock, 'providerId' | 'providerLabel' | 'items'>,
    showSourceBadges: boolean,
): boolean => {
    if (!showSourceBadges) return false;
    const hasSectionProviderHeading = section.providerLabel.trim().length > 0;
    const allItemsMatchSectionProvider = section.items.every(item => item.providerId === section.providerId);
    if (hasSectionProviderHeading && allItemsMatchSectionProvider) return false;
    return true;
};

/** Feed sections re-read on their own: SoundCloud's activity Feed and Bandcamp's Music Feed. */
export const isProviderFeedSection = (section: Pick<StreamingSectionBlock, 'id'>): boolean => (
    section.id.endsWith('-feed')
);

/** The Bandcamp Music Feed, whose header offers "play one song per album" as a queue. */
export const isBandcampMusicFeedSection = (section: Pick<StreamingSectionBlock, 'id'>): boolean => (
    section.id.endsWith(`:${MUSIC_FEED_SECTION}`)
);

/** Returns true when a section paginates strictly via the manual Load More button rather than auto-loading on scroll. */
export const isManualPaginationSection = (
    section: Pick<StreamingSectionBlock, 'id' | 'paginationKind'>,
): boolean => (
    isBandcampMusicFeedSection(section) || section.paginationKind === 'explore'
);

/** Returns true when a section renders as a collapsible music subsection inside a provider accordion group. */
export const isMusicSubsection = (section: Pick<StreamingSectionBlock, 'id'>): boolean => (
    isBandcampMusicFeedSection(section) || section.id.endsWith(`:${DISCOVER_SECTION}`)
);

/** Formats a track duration in milliseconds as `m:ss` for compact feed rows. */
export const formatFeedDuration = (durationMs?: number): string => {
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
