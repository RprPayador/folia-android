import type { BravaisItem } from './bravaisLayer';

// src/library/suites/bravais/bravaisTileA11y.ts
// Bravais 磁贴可访问名称组装：按 DOM 可见顺序（角标 → 标题 → 副标题 → 可选隐藏曲目数）生成 aria-labelledby，
// 保证折叠态按钮的可访问名称严格包含屏幕可见文本（WCAG 2.2 SC 2.5.3），同时避免标题与副标题相同、角标已含曲目数
// 或「仅显示正在播放序号」隐藏非当前序号时的冗余与噪声。

export type BravaisTileA11y = {
    badgeId?: string;
    titleId?: string;
    subtitleId?: string;
    trackCountId?: string;
    badgeHidden: boolean;
    showTrackCountSrOnly: boolean;
    labelledBy?: string;
};

const normalizeText = (value: string | undefined): string => (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** 角标里已经带着曲目数（「歌单 · 124」vs「124 首」）时不再额外附加隐藏曲目数节点，避免重复播报。 */
export const badgeContainsTrackCount = (badge: string, trackCountLabel: string): boolean => {
    const normalizedBadge = normalizeText(badge);
    const normalizedCount = normalizeText(trackCountLabel);
    if (!normalizedBadge || !normalizedCount) return false;
    if (normalizedBadge.includes(normalizedCount)) return true;
    const countDigits = normalizedCount.match(/\d+/)?.[0];
    if (!countDigits) return false;
    return new RegExp(`(^|\\D)${countDigits}(\\D|$)`).test(normalizedBadge);
};

export const resolveBravaisTileA11y = ({
    idPrefix,
    item,
    isHeading,
    isExpanded,
    isCurrent,
    badgeCurrentOnly,
}: {
    idPrefix: string;
    item: BravaisItem | null;
    isHeading: boolean;
    isExpanded: boolean;
    isCurrent: boolean;
    badgeCurrentOnly: boolean;
}): BravaisTileA11y | null => {
    if (!item) return null;

    const badgeHidden = !isHeading && Boolean(badgeCurrentOnly && item.badgeIsIndex && !isCurrent);
    const hasVisibleBadge = !badgeHidden && Boolean(item.badge.trim());
    const hasTitle = Boolean(item.title.trim());
    const normalizedTitle = normalizeText(item.title);
    const normalizedSubtitle = normalizeText(item.subtitle);
    const hasDistinctSubtitle = !isExpanded && Boolean(normalizedSubtitle) && normalizedSubtitle !== normalizedTitle;
    const showTrackCountSrOnly = !isHeading
        && !isExpanded
        && Boolean(item.trackCountLabel?.trim())
        && !(hasVisibleBadge && badgeContainsTrackCount(item.badge, item.trackCountLabel ?? ''));

    const badgeId = hasVisibleBadge ? `${idPrefix}-badge` : undefined;
    const titleId = hasTitle ? `${idPrefix}-title` : undefined;
    const subtitleId = hasDistinctSubtitle ? `${idPrefix}-subtitle` : undefined;
    const trackCountId = showTrackCountSrOnly ? `${idPrefix}-count` : undefined;

    const ids = isExpanded
        ? [badgeId, titleId]
        : [badgeId, titleId, subtitleId, trackCountId];
    const labelledBy = ids.filter((id): id is string => Boolean(id)).join(' ') || undefined;

    return {
        badgeId,
        titleId,
        subtitleId,
        trackCountId,
        badgeHidden,
        showTrackCountSrOnly,
        labelledBy,
    };
};
