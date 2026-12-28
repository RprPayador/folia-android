import { describe, expect, it } from 'vitest';
import {
    CAROUSEL_PREVIEW_LIMIT,
    computeStreamingBottomPadding,
    formatFeedDuration,
    formatProviderAccordionHeading,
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
    resolveStreamingProviderAvatarSrc,
    resolveTypeBadgeLabel,
    shouldShowSectionCardSourceBadge,
    toggleAccordionSectionId,
    TRACK_ROW_HEIGHT_PX,
} from '../../../src/components/android/streamingSectionModels';
import type { StreamingCardItem, StreamingSectionBlock } from '../../../src/components/android/useAndroidStreamingFeeds';
import { DISCOVER_SECTION, MUSIC_FEED_SECTION } from '../../../src/components/android/useBandcampMusicFeed';

// test/unit/android/streamingSectionModels.test.ts
// Direct unit tests for all exported pure helpers in src/components/android/streamingSectionModels.ts.

const makeCardItem = (id: string, providerId: StreamingSectionBlock['providerId'] = 'netease'): StreamingCardItem => ({
    collection: {
        id,
        name: `Collection ${id}`,
        type: 'album',
        providerId,
    },
    providerId,
    providerLabel: providerId === 'bandcamp' ? 'Bandcamp' : providerId === 'soundcloud' ? 'SoundCloud' : 'NetEase',
    providerMark: { letter: 'N', color: '#e53935' },
    subtitle: 'Artist',
});

const makeSection = (overrides: Partial<StreamingSectionBlock> = {}): StreamingSectionBlock => ({
    id: 'netease:playlists',
    providerId: 'netease',
    providerLabel: 'NetEase',
    providerMark: { letter: 'N', color: '#e53935' },
    title: 'Playlists',
    items: [makeCardItem('1')],
    isLoading: false,
    needsSignIn: false,
    signedIn: true,
    error: false,
    ...overrides,
});

describe('streamingSectionModels', () => {
    it('exports expected layout constants', () => {
        expect(CAROUSEL_PREVIEW_LIMIT).toBe(24);
        expect(TRACK_ROW_HEIGHT_PX).toBe(66);
        expect(PAGINATION_LOOKAHEAD_ROWS).toBe(4);
    });

    describe('resolveTypeBadgeLabel', () => {
        const t = (key: string) => `i18n:${key}`;

        it('maps every supported groupTag to its localized badge key', () => {
            expect(resolveTypeBadgeLabel('collection', t)).toBe('i18n:android.badges.purchased');
            expect(resolveTypeBadgeLabel('wishlist', t)).toBe('i18n:android.badges.wishlist');
            expect(resolveTypeBadgeLabel('likes', t)).toBe('i18n:android.badges.likes');
            expect(resolveTypeBadgeLabel('track', t)).toBe('i18n:android.badges.single');
            expect(resolveTypeBadgeLabel('playlist', t)).toBe('i18n:android.badges.playlist');
            expect(resolveTypeBadgeLabel('daily', t)).toBe('i18n:android.badges.daily');
            expect(resolveTypeBadgeLabel('album', t)).toBe('i18n:android.badges.album');
        });

        it('returns null when groupTag is omitted', () => {
            expect(resolveTypeBadgeLabel(undefined, t)).toBeNull();
        });
    });

    describe('formatStreamingSectionHeading & formatStreamingSubSectionTitle', () => {
        it('avoids duplicated provider prefixes and handles blank inputs', () => {
            expect(formatStreamingSectionHeading('Bandcamp', 'Bandcamp Discover')).toBe('Bandcamp · Discover');
            expect(formatStreamingSectionHeading('Bandcamp', 'bandcamp music feed')).toBe('Bandcamp · music feed');
            expect(formatStreamingSectionHeading('SoundCloud', 'SoundCloud')).toBe('SoundCloud');
            expect(formatStreamingSectionHeading('NetEase', 'Daily Mix')).toBe('NetEase · Daily Mix');
            expect(formatStreamingSectionHeading('NetEase', '   ')).toBe('NetEase');
            expect(formatStreamingSectionHeading('   ', 'Featured')).toBe('Featured');
        });

        it('strips redundant leading platform prefix from subsection titles', () => {
            expect(formatStreamingSubSectionTitle('Bandcamp', 'Bandcamp Discover')).toBe('Discover');
            expect(formatStreamingSubSectionTitle('Bandcamp', 'bandcamp Music Feed')).toBe('Music Feed');
            expect(formatStreamingSubSectionTitle('Bandcamp', 'Collection')).toBe('Collection');
            expect(formatStreamingSubSectionTitle('Bandcamp', '  ')).toBe('Bandcamp');
            expect(formatStreamingSubSectionTitle('', 'Featured')).toBe('Featured');
        });
    });

    describe('resolveSectionDisplayCount', () => {
        it('prefers authoritative totalCount when positive and at least items.length', () => {
            expect(resolveSectionDisplayCount({ items: [makeCardItem('1')], totalCount: 42 })).toBe(42);
            expect(resolveSectionDisplayCount({ items: [makeCardItem('1'), makeCardItem('2')], totalCount: 1 })).toBe(2);
            expect(resolveSectionDisplayCount({ items: [makeCardItem('1'), makeCardItem('2')], totalCount: 0 })).toBe(2);
            expect(resolveSectionDisplayCount({ items: [makeCardItem('1')], totalCount: undefined })).toBe(1);
        });
    });

    describe('shouldShowSectionCardSourceBadge', () => {
        it('returns false when showSourceBadges is disabled', () => {
            const mixedSection = makeSection({
                items: [makeCardItem('1', 'netease'), makeCardItem('2', 'bandcamp')],
            });
            expect(shouldShowSectionCardSourceBadge(mixedSection, false)).toBe(false);
        });

        it('returns false when section heading already names the provider and all items match it', () => {
            const singleProviderSection = makeSection({
                providerId: 'netease',
                providerLabel: 'NetEase',
                items: [makeCardItem('1', 'netease'), makeCardItem('2', 'netease')],
            });
            expect(shouldShowSectionCardSourceBadge(singleProviderSection, true)).toBe(false);
        });

        it('returns true when cross-provider items exist or providerLabel is blank', () => {
            const mixedSection = makeSection({
                providerId: 'netease',
                providerLabel: 'NetEase',
                items: [makeCardItem('1', 'netease'), makeCardItem('2', 'bandcamp')],
            });
            const unlabeledSection = makeSection({
                providerId: 'netease',
                providerLabel: '   ',
                items: [makeCardItem('1', 'netease')],
            });
            expect(shouldShowSectionCardSourceBadge(mixedSection, true)).toBe(true);
            expect(shouldShowSectionCardSourceBadge(unlabeledSection, true)).toBe(true);
        });
    });

    describe('section classification helpers', () => {
        it('identifies provider feeds, Bandcamp music feed, manual pagination, and music subsections', () => {
            const soundcloudFeed = { id: 'soundcloud:soundcloud-feed', paginationKind: 'explore' as const };
            const bandcampFeed = { id: `bandcamp:${MUSIC_FEED_SECTION}` };
            const bandcampDiscover = { id: `bandcamp:${DISCOVER_SECTION}`, paginationKind: 'explore' as const };
            const albumsSection = { id: 'netease:albums', paginationKind: 'albums' as const };

            expect(isProviderFeedSection(soundcloudFeed)).toBe(true);
            expect(isProviderFeedSection(bandcampFeed)).toBe(true);
            expect(isProviderFeedSection(albumsSection)).toBe(false);

            expect(isBandcampMusicFeedSection(bandcampFeed)).toBe(true);
            expect(isBandcampMusicFeedSection(soundcloudFeed)).toBe(false);

            expect(isManualPaginationSection(bandcampFeed)).toBe(true);
            expect(isManualPaginationSection(soundcloudFeed)).toBe(true);
            expect(isManualPaginationSection(bandcampDiscover)).toBe(true);
            expect(isManualPaginationSection(albumsSection)).toBe(false);

            expect(isMusicSubsection(bandcampFeed)).toBe(true);
            expect(isMusicSubsection(bandcampDiscover)).toBe(true);
            expect(isMusicSubsection(soundcloudFeed)).toBe(false);
            expect(isMusicSubsection(albumsSection)).toBe(false);
        });
    });

    describe('formatFeedDuration', () => {
        it('formats valid positive durations as m:ss with zero-padded seconds', () => {
            expect(formatFeedDuration(5_000)).toBe('0:05');
            expect(formatFeedDuration(65_400)).toBe('1:05');
            expect(formatFeedDuration(214_999)).toBe('3:34');
            expect(formatFeedDuration(3_600_000)).toBe('60:00');
        });

        it('returns empty string for missing, non-positive, or non-finite durations', () => {
            expect(formatFeedDuration(undefined)).toBe('');
            expect(formatFeedDuration(0)).toBe('');
            expect(formatFeedDuration(-1000)).toBe('');
            expect(formatFeedDuration(Number.NaN)).toBe('');
            expect(formatFeedDuration(Number.POSITIVE_INFINITY)).toBe('');
        });
    });

    describe('resolveStreamingProviderAvatarSrc', () => {
        it('returns empty string for missing or blank input', () => {
            expect(resolveStreamingProviderAvatarSrc(undefined)).toBe('');
            expect(resolveStreamingProviderAvatarSrc('   ')).toBe('');
        });

        it('upgrades http to https and preserves Bandcamp 00 avatar URLs', () => {
            const upgraded = resolveStreamingProviderAvatarSrc('http://example.com/avatar.jpg');
            expect(upgraded.startsWith('https://example.com/avatar.jpg')).toBe(true);

            const bandcampAvatar = 'http://f4.bcbits.com/img/0012345678_41.jpg';
            const resolvedBandcamp = resolveStreamingProviderAvatarSrc(bandcampAvatar);
            expect(resolvedBandcamp.startsWith('https://')).toBe(true);
            expect(resolvedBandcamp).toContain('0012345678');
        });
    });

    describe('groupStreamingSectionsByProvider & formatProviderAccordionHeading', () => {
        it('aggregates sections by providerId, backfills avatar, and sums counts only for signed-in sections', () => {
            const sections: StreamingSectionBlock[] = [
                makeSection({
                    id: `bandcamp:${MUSIC_FEED_SECTION}`,
                    providerId: 'bandcamp',
                    providerLabel: 'Bandcamp',
                    providerMark: { letter: 'B', color: '#1da0c3' },
                    title: 'Music Feed',
                    items: [makeCardItem('b1', 'bandcamp')],
                    totalCount: 10,
                    needsSignIn: true,
                    signedIn: false,
                }),
                makeSection({
                    id: `bandcamp:${DISCOVER_SECTION}`,
                    providerId: 'bandcamp',
                    providerLabel: 'Bandcamp',
                    providerMark: { letter: 'B', color: '#1da0c3' },
                    providerAvatarUrl: 'https://f4.bcbits.com/img/0011223344_41.jpg',
                    title: 'Discover',
                    items: [makeCardItem('b2', 'bandcamp'), makeCardItem('b3', 'bandcamp')],
                    totalCount: 25,
                    needsSignIn: false,
                    signedIn: true,
                }),
                makeSection({
                    id: 'netease:playlists',
                    providerId: 'netease',
                    providerLabel: 'NetEase',
                    title: 'Playlists',
                    items: [makeCardItem('n1', 'netease')],
                    totalCount: 5,
                    needsSignIn: false,
                    signedIn: true,
                }),
            ];

            const groups = groupStreamingSectionsByProvider(sections);
            expect(groups).toHaveLength(2);
            expect(groups[0].providerId).toBe('bandcamp');
            expect(groups[0].sections).toHaveLength(2);
            expect(groups[0].providerAvatarUrl).toBe('https://f4.bcbits.com/img/0011223344_41.jpg');
            expect(groups[0].needsSignIn).toBe(false);
            expect(groups[0].signedIn).toBe(true);
            // First section had needsSignIn=true so its count is excluded; only second section (25) is summed.
            expect(groups[0].totalCount).toBe(25);

            expect(groups[1].providerId).toBe('netease');
            expect(groups[1].totalCount).toBe(5);
        });

        it('formats single non-subsection group with section title and subsection/multi-section groups with provider label only', () => {
            const singleRegular = {
                providerLabel: 'NetEase',
                sections: [makeSection({ id: 'netease:playlists', title: 'Playlists' })],
            };
            const singleMusicSubsection = {
                providerLabel: 'Bandcamp',
                sections: [makeSection({ id: `bandcamp:${DISCOVER_SECTION}`, providerId: 'bandcamp', title: 'Discover' })],
            };
            const multiSection = {
                providerLabel: 'Bandcamp',
                sections: [
                    makeSection({ id: 'bandcamp:collection', providerId: 'bandcamp', title: 'Collection' }),
                    makeSection({ id: 'bandcamp:wishlist', providerId: 'bandcamp', title: 'Wishlist' }),
                ],
            };

            expect(formatProviderAccordionHeading(singleRegular)).toBe('NetEase · Playlists');
            expect(formatProviderAccordionHeading(singleMusicSubsection)).toBe('Bandcamp');
            expect(formatProviderAccordionHeading(multiSection)).toBe('Bandcamp');
        });
    });

    describe('accordion & carousel selection helpers', () => {
        const items = [{ id: 'netease' }, { id: 'bandcamp' }, { id: 'soundcloud' }];

        it('resolves expanded accordion id across empty, collapsed, matching, and stale inputs', () => {
            expect(resolveAccordionExpandedId('netease', [])).toBeNull();
            expect(resolveAccordionExpandedId(null, items)).toBeNull();
            expect(resolveAccordionExpandedId('bandcamp', items)).toBe('bandcamp');
            expect(resolveAccordionExpandedId('missing', items)).toBe('netease');
            expect(resolveAccordionExpandedId(undefined, items)).toBe('netease');
        });

        it('toggles accordion section id cleanly', () => {
            expect(toggleAccordionSectionId('netease', 'netease')).toBeNull();
            expect(toggleAccordionSectionId('netease', 'bandcamp')).toBe('bandcamp');
            expect(toggleAccordionSectionId(null, 'bandcamp')).toBe('bandcamp');
        });

        it('resolves expanded carousel section or null when collapsed or stale', () => {
            const s1 = makeSection({ id: 'netease:playlists' });
            const s2 = makeSection({ id: 'bandcamp:albums', providerId: 'bandcamp' });
            expect(resolveExpandedCarouselSection(null, [s1, s2])).toBeNull();
            expect(resolveExpandedCarouselSection('bandcamp:albums', [s1, s2])).toBe(s2);
            expect(resolveExpandedCarouselSection('stale', [s1, s2])).toBeNull();
        });
    });

    describe('computeStreamingBottomPadding', () => {
        it('returns exact CSS safe-area padding for all rail and mini-player combinations', () => {
            expect(computeStreamingBottomPadding({ useLeftRail: true, hasMiniPlayer: true }))
                .toBe('calc(var(--folia-safe-bottom) + 80px)');
            expect(computeStreamingBottomPadding({ useLeftRail: true, hasMiniPlayer: false }))
                .toBe('calc(var(--folia-safe-bottom) + 28px)');
            expect(computeStreamingBottomPadding({ useLeftRail: false, hasMiniPlayer: true }))
                .toBe('calc(var(--folia-safe-bottom) + 118px)');
            expect(computeStreamingBottomPadding({ useLeftRail: false, hasMiniPlayer: false }))
                .toBe('calc(var(--folia-safe-bottom) + 58px)');
        });
    });
});
