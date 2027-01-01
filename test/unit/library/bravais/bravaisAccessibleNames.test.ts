// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: vi.fn() },
    useTranslation: () => ({ t: (key: string) => key }),
}));

import BravaisTile, { type BravaisTileHandlers } from '@/library/suites/bravais/BravaisTile';
import { BravaisSeamCollectionMeta } from '@/library/suites/bravais/BravaisSeamCollection';
import { badgeContainsTrackCount, resolveBravaisTileA11y } from '@/library/suites/bravais/bravaisTileA11y';
import type { BravaisItem } from '@/library/suites/bravais/bravaisLayer';
import zhCN from '@/i18n/locales/zh-CN';
import en from '@/i18n/locales/en';
import inLocale from '@/i18n/locales/in';
import viLocale from '@/i18n/locales/vi';

// test/unit/library/bravais/bravaisAccessibleNames.test.ts
// 校验 Bravais 磁贴（折叠态、展开态聚焦卡、节标题、仅显示正在播放序号）、每日推荐翻日按钮及四语种文案的可访问名称策略。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | null = null;

const createHandlers = (): BravaisTileHandlers => ({
    activate: vi.fn(),
    playFromWall: vi.fn(),
    play: vi.fn(),
    enqueue: vi.fn(),
    canCollect: () => false,
    collect: vi.fn(),
    canSaveToPlaylist: () => false,
    saveToPlaylist: vi.fn(),
    canOpenAlbum: () => false,
    openAlbum: vi.fn(),
    canOpenArtist: () => false,
    openArtist: vi.fn(),
    menuFor: () => [],
    runMenu: vi.fn(),
    hover: vi.fn(),
    togglesCurrent: false,
});

const renderNode = async (element: React.ReactElement) => {
    await act(async () => {
        root = createRoot(host);
        root.render(element);
    });
};

/** 模拟 ARIA aria-labelledby 引用解析，返回组合后的可访问名称文本。 */
const resolveLabelledByText = (element: Element | null): string => {
    const ids = (element?.getAttribute('aria-labelledby') ?? '').trim().split(/\s+/).filter(Boolean);
    return ids
        .map(id => {
            const target = document.getElementById(id);
            if (!target) return '';
            const explicit = target.getAttribute('aria-label');
            return (explicit ?? target.textContent ?? '').trim();
        })
        .filter(Boolean)
        .join(' ');
};

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
});

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host.remove();
});

describe('bravaisTileA11y', () => {
    it('detects when badge text already includes the track count', () => {
        expect(badgeContainsTrackCount('Playlist · 124', '124 songs')).toBe(true);
        expect(badgeContainsTrackCount('歌单 · 124', '124 首')).toBe(true);
        expect(badgeContainsTrackCount('Playlist', '124 songs')).toBe(false);
        expect(badgeContainsTrackCount('Playlist · 12', '124 songs')).toBe(false);
    });

    it('omits hidden index badge id when badgeCurrentOnly is active for non-current tracks', () => {
        const track: BravaisItem = {
            key: 'track:1',
            kind: 'track',
            title: 'Nocturne',
            subtitle: 'Chopin',
            badge: '01',
            badgeIsIndex: true,
        };
        const hiddenResult = resolveBravaisTileA11y({
            idPrefix: 'tile',
            item: track,
            isHeading: false,
            isExpanded: false,
            isCurrent: false,
            badgeCurrentOnly: true,
        });
        expect(hiddenResult?.badgeHidden).toBe(true);
        expect(hiddenResult?.badgeId).toBeUndefined();
        expect(hiddenResult?.labelledBy).toBe('tile-title tile-subtitle');

        const currentResult = resolveBravaisTileA11y({
            idPrefix: 'tile',
            item: track,
            isHeading: false,
            isExpanded: false,
            isCurrent: true,
            badgeCurrentOnly: true,
        });
        expect(currentResult?.badgeHidden).toBe(false);
        expect(currentResult?.badgeId).toBe('tile-badge');
        expect(currentResult?.labelledBy).toBe('tile-badge tile-title tile-subtitle');
    });
});

describe('BravaisTile accessible names', () => {
    const baseProps = {
        slotKey: '0:0',
        rect: { x: 0, y: 0, width: 220, height: 220 },
        kind: 'content' as const,
        seeThrough: false,
        step: undefined,
        nowPlayingKey: null,
        expanded: false,
        keyboardFocused: false,
        queued: false,
        pixelScale: 1,
        reducedMotion: true,
        didDragRef: { current: false },
    };

    it('includes visible badge and title in collapsed button accessible name without duplicating track count', async () => {
        const playlist: BravaisItem = {
            key: 'card:playlist:liked',
            kind: 'playlist',
            title: 'Liked Songs',
            subtitle: 'Personal favorites',
            badge: 'Playlist · 12',
            trackCountLabel: '12 songs',
            special: 'liked',
        };
        await renderNode(React.createElement(BravaisTile, { ...baseProps, item: playlist, handlers: createHandlers() }));

        const article = host.querySelector('article');
        expect(article?.getAttribute('role')).toBe('button');
        expect(article?.getAttribute('aria-label')).toBeNull();
        expect(resolveLabelledByText(article)).toBe('Playlist · 12 Liked Songs Personal favorites');
        expect(host.querySelector('.sr-only')).toBeNull();
    });

    it('adds sr-only trackCountLabel when badge does not contain count and deduplicates identical title/subtitle', async () => {
        const playlist: BravaisItem = {
            key: 'card:playlist:plain',
            kind: 'playlist',
            title: 'Liked Songs',
            subtitle: 'Liked Songs',
            badge: 'Playlist',
            trackCountLabel: '12 songs',
        };
        await renderNode(React.createElement(BravaisTile, { ...baseProps, item: playlist, handlers: createHandlers() }));

        const article = host.querySelector('article');
        expect(resolveLabelledByText(article)).toBe('Playlist Liked Songs 12 songs');
        expect(host.querySelector('.sr-only')?.textContent).toBe('12 songs');
    });

    it('hides non-current index badge from accessible name when badgeCurrentOnly is enabled', async () => {
        const track: BravaisItem = {
            key: 'track:01',
            kind: 'track',
            title: 'Clair de Lune',
            subtitle: 'Debussy',
            badge: '01',
            badgeIsIndex: true,
        };
        await renderNode(React.createElement(BravaisTile, {
            ...baseProps,
            item: track,
            badgeCurrentOnly: true,
            handlers: createHandlers(),
        }));

        const article = host.querySelector('article');
        const badge = host.querySelector('.lattice-poster-badge');
        expect(badge?.getAttribute('aria-hidden')).toBe('true');
        expect(resolveLabelledByText(article)).toBe('Clair de Lune Debussy');
    });

    it('uses role="group" on expanded focus cards without overriding inner action button names', async () => {
        const track: BravaisItem = {
            key: 'track:expanded',
            kind: 'track',
            title: 'River Flows in You',
            subtitle: 'Yiruma',
            badge: '03',
            badgeIsIndex: true,
            artists: ['Yiruma'],
            album: 'First Love',
            durationLabel: '3:08',
        };
        await renderNode(React.createElement(BravaisTile, {
            ...baseProps,
            item: track,
            expanded: true,
            handlers: createHandlers(),
        }));

        const article = host.querySelector('article');
        const playButton = host.querySelector<HTMLButtonElement>('[data-bravais-action="play"]');
        expect(article?.getAttribute('role')).toBe('group');
        expect(resolveLabelledByText(article)).toBe('03 River Flows in You');
        expect(playButton?.getAttribute('aria-label')).toBe('libraryBravais.playNow');
    });

    it('does not assign button role to heading tiles and labels them with visible badge and title', async () => {
        const heading: BravaisItem = {
            key: 'heading:1',
            kind: 'playlist',
            title: 'Featured Playlists',
            subtitle: '8 items',
            badge: '01',
        };
        await renderNode(React.createElement(BravaisTile, {
            ...baseProps,
            kind: 'heading',
            item: heading,
            handlers: createHandlers(),
        }));

        const article = host.querySelector('article');
        expect(article?.getAttribute('role')).toBeNull();
        expect(resolveLabelledByText(article)).toBe('01 Featured Playlists 8 items');
    });
});

describe('BravaisSeamCollectionMeta daily step buttons', () => {
    it('uses localized previousLabel and nextLabel for both aria-label and title instead of bare punctuation', async () => {
        await renderNode(React.createElement(BravaisSeamCollectionMeta, {
            collection: {
                menu: [],
                moreLabel: 'More',
                daily: {
                    label: 'Today',
                    ariaLabel: 'Recommendation date',
                    previousLabel: 'Previous day',
                    nextLabel: 'Next day',
                    disabled: false,
                    onPrevious: vi.fn(),
                    onNext: vi.fn(),
                    refreshLabel: 'Refresh',
                },
            },
        }));

        const prev = host.querySelector<HTMLButtonElement>('[data-bravais-seam-action="daily-previous"]');
        const next = host.querySelector<HTMLButtonElement>('[data-bravais-seam-action="daily-next"]');
        expect(prev?.getAttribute('aria-label')).toBe('Previous day');
        expect(prev?.getAttribute('title')).toBe('Previous day');
        expect(next?.getAttribute('aria-label')).toBe('Next day');
        expect(next?.getAttribute('title')).toBe('Next day');
        expect(prev?.getAttribute('aria-label')).not.toBe('‹');
        expect(next?.getAttribute('aria-label')).not.toBe('›');
    });
});

describe('four-language daily recommendation step labels', () => {
    it('defines non-empty previousRecommendationDay and nextRecommendationDay in all four locales', () => {
        const locales = [
            { name: 'zh-CN', home: zhCN.home },
            { name: 'en', home: en.home },
            { name: 'in', home: inLocale.home },
            { name: 'vi', home: viLocale.home },
        ];
        for (const locale of locales) {
            expect(locale.home.previousRecommendationDay.trim(), `${locale.name} previousRecommendationDay`).not.toBe('');
            expect(locale.home.nextRecommendationDay.trim(), `${locale.name} nextRecommendationDay`).not.toBe('');
            expect(locale.home.previousRecommendationDay).not.toBe('‹');
            expect(locale.home.nextRecommendationDay).not.toBe('›');
        }
    });
});
