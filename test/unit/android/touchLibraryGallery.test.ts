// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AndroidGalleryCard } from '../../../src/components/android/AndroidGalleryCard';
import { AndroidStreamingSectionList } from '../../../src/components/android/AndroidStreamingSectionList';
import { AndroidFoliaPlaylistsView, AndroidLocalLibraryView } from '../../../src/components/android/AndroidHomeSections';
import type { StreamingSectionBlock } from '../../../src/components/android/useAndroidStreamingFeeds';
import { settingsTokens } from '../../../src/components/modal/settings/kit/kitTheme';
import { registerCoverUrlRule } from '../../../src/utils/coverUrl';
import type { ProviderCollection } from '../../../src/types/onlineMusic';

// Verifies touch library gallery card DOM contracts, unified accordion rendering, theme token fallbacks, and WebView <= 110 CSS compatibility baseline.

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal();
    return {
        ...(actual as Record<string, unknown>),
        useTranslation: () => ({ t: (key: string) => key }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ANDROID_DIR = resolve(process.cwd(), 'src/components/android');
const readCss = (file: string) => readFileSync(resolve(ANDROID_DIR, file), 'utf8');

/** Extracts all top-level CSS rule bodies matching a selector without relying on file order or adjacent selectors. */
const extractRuleBodies = (css: string, selectorPattern: RegExp): string[] => {
    const bodies: string[] = [];
    const matcher = new RegExp(selectorPattern.source, selectorPattern.flags.includes('g') ? selectorPattern.flags : `${selectorPattern.flags}g`);
    let match: RegExpExecArray | null;
    while ((match = matcher.exec(css)) !== null) {
        const braceStart = css.indexOf('{', match.index);
        if (braceStart === -1) continue;
        let depth = 1;
        let cursor = braceStart + 1;
        while (cursor < css.length && depth > 0) {
            if (css[cursor] === '{') depth += 1;
            else if (css[cursor] === '}') depth -= 1;
            cursor += 1;
        }
        if (depth === 0) {
            bodies.push(css.slice(braceStart + 1, cursor - 1));
        }
    }
    return bodies;
};

class MockResizeObserver {
    private cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
    }
    observe(target: Element) {
        this.cb(
            [
                {
                    target,
                    contentRect: {
                        width: 400,
                        height: 640,
                        top: 0,
                        left: 0,
                        bottom: 640,
                        right: 400,
                        x: 0,
                        y: 0,
                        toJSON: () => ({}),
                    },
                } as ResizeObserverEntry,
            ],
            this as unknown as ResizeObserver,
        );
    }
    unobserve() {}
    disconnect() {}
}

const HARDCODED_PALETTE_UTILITY = /(?:^|\s)(?:(?:bg|text|border)-(?:zinc|neutral|stone|white|black|\[#[0-9a-f]{3,8}\])|shadow-2xl|backdrop-blur)(?:\/|\s|$)/i;

const collectPaletteUtilityOffenders = (rootEl: HTMLElement): string[] => {
    const offenders: string[] = [];
    const elements = rootEl.querySelectorAll<HTMLElement>('*');
    for (const el of elements) {
        const cls = typeof el.className === 'string' ? el.className : '';
        if (HARDCODED_PALETTE_UTILITY.test(cls)) {
            offenders.push(`${el.tagName.toLowerCase()}.${cls}`);
        }
    }
    return offenders;
};

const makeCollection = (id: string, providerId: 'bandcamp' | 'netease' = 'bandcamp'): ProviderCollection => ({
    id,
    providerId,
    type: 'album',
    name: `Album ${id}`,
    trackCount: 10,
    artists: [{ id: `artist-${id}`, name: 'Artist A' }],
});

describe('touch library gallery card', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    const mountCard = async (props: Partial<React.ComponentProps<typeof AndroidGalleryCard>> = {}) => {
        await act(async () => {
            root.render(
                React.createElement(AndroidGalleryCard, {
                    title: '深夜书房 · 纯音乐',
                    testId: 'android-collection-card',
                    onSelect: () => undefined,
                    ...props,
                }),
            );
        });
        return container;
    };

    it('puts a square full-bleed cover first and the information under it', async () => {
        const undo = registerCoverUrlRule({
            provider: 'unit-test',
            sized: (url, size) => (url.hostname === 'covers.test' ? `${url.origin}${url.pathname}?size=${size}` : null),
            identity: () => null,
            original: () => null,
            requestedSize: () => undefined,
        });
        try {
            await mountCard({
                coverUrl: 'https://covers.test/art/1.jpg',
                eyebrowColor: '#e60026',
                eyebrowLabel: '网易云 · 歌单',
                countLabel: '42 首',
                subtitle: 'Folia 用户',
            });

            const cover = container.querySelector('.android-gallery-cover');
            const eyebrow = container.querySelector('.android-gallery-eyebrow');
            const title = container.querySelector('.android-gallery-title');
            const sub = container.querySelector('.android-gallery-sub');

            expect(cover).not.toBeNull();
            expect(eyebrow).not.toBeNull();
            expect(title).not.toBeNull();
            expect(sub).not.toBeNull();

            // DOM document order: cover -> eyebrow -> title -> sub.
            expect(cover?.compareDocumentPosition(eyebrow as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
            expect(eyebrow?.compareDocumentPosition(title as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
            expect(title?.compareDocumentPosition(sub as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

            expect(container.querySelector('[data-testid="android-card-source-badge"]')?.textContent).toContain('网易云 · 歌单');
            expect(container.textContent).toContain('42 首');
            expect(container.textContent).toContain('Folia 用户');

            const img = container.querySelector<HTMLImageElement>('.android-gallery-cover img');
            expect(img?.getAttribute('src')).toBe('https://covers.test/art/1.jpg?size=384');
            expect(collectPaletteUtilityOffenders(container)).toEqual([]);
        } finally {
            undo();
        }
    });

    it('keeps the card accessible when nothing but the title is known', async () => {
        await mountCard();
        expect(container.querySelector('.android-gallery-empty')).not.toBeNull();
        expect(container.querySelector('.android-gallery-eyebrow')).toBeNull();
        expect(container.querySelector('.android-gallery-sub')).toBeNull();
        expect(container.textContent).toContain('深夜书房 · 纯音乐');
    });

    it('marks the selected card, passes data attributes through, and fires onSelect on click', async () => {
        const onSelect = vi.fn();
        await mountCard({
            isSelected: true,
            dataSourceId: 'bandcamp',
            dataCollectionGroup: 'album',
            onSelect,
        });

        const button = container.querySelector<HTMLButtonElement>('[data-testid="android-collection-card"]');
        expect(button).not.toBeNull();
        expect(button?.classList.contains('android-gallery-card')).toBe(true);
        expect(button?.classList.contains('is-selected')).toBe(true);
        expect(button?.getAttribute('data-source-id')).toBe('bandcamp');
        expect(button?.getAttribute('data-collection-group')).toBe('album');

        await act(async () => {
            button?.click();
        });
        expect(onSelect).toHaveBeenCalledTimes(1);
    });
});

describe('touch library rendered views and theme contracts', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        Object.defineProperty(container, 'clientWidth', { value: 400, configurable: true });
        Object.defineProperty(container, 'clientHeight', { value: 640, configurable: true });
        document.body.appendChild(container);
        root = createRoot(container);
        vi.stubGlobal('ResizeObserver', MockResizeObserver);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('renders one unified accordion scroll flow with music subsections and without pinned top/bottom docks', async () => {
        const bandcampFeed: StreamingSectionBlock = {
            id: 'rec:bandcamp:bandcamp-music-feed',
            providerId: 'bandcamp',
            providerLabel: 'Bandcamp',
            providerMark: { color: '#1da0c3', letter: 'B' },
            title: 'Music Feed',
            items: [
                {
                    collection: makeCollection('bc-1', 'bandcamp'),
                    providerId: 'bandcamp',
                    providerLabel: 'Bandcamp',
                    providerMark: { color: '#1da0c3', letter: 'B' },
                    subtitle: 'Artist A',
                    groupTag: 'album',
                },
            ],
            totalCount: 1,
            isLoading: false,
            error: false,
            signedIn: true,
            needsSignIn: false,
        };
        const neteasePlaylists: StreamingSectionBlock = {
            id: 'netease-playlists',
            providerId: 'netease',
            providerLabel: 'NetEase',
            providerMark: { color: '#e60026', letter: 'N' },
            title: 'Playlists',
            items: [
                {
                    collection: makeCollection('ne-1', 'netease'),
                    providerId: 'netease',
                    providerLabel: 'NetEase',
                    providerMark: { color: '#e60026', letter: 'N' },
                    subtitle: 'Artist B',
                    groupTag: 'playlist',
                },
            ],
            totalCount: 1,
            isLoading: false,
            error: false,
            signedIn: true,
            needsSignIn: false,
        };

        await act(async () => {
            root.render(
                React.createElement(AndroidStreamingSectionList, {
                    sections: [bandcampFeed, neteasePlaylists],
                    columns: 2,
                    layoutMode: 'accordion',
                    expandedCarouselSectionId: null,
                    onExpandedCarouselSectionChange: vi.fn(),
                    hasMiniPlayer: false,
                    useLeftRail: false,
                    showSourceBadges: true,
                    selectedCollection: null,
                    onSelectCollection: vi.fn(),
                    onTriggerWebLogin: vi.fn(),
                    onTriggerQrLogin: vi.fn(),
                    onTriggerCookieLogin: vi.fn(),
                    onRefresh: vi.fn(),
                }),
            );
        });

        const scrollRoot = container.querySelector<HTMLElement>('[data-testid="android-streaming-sections"]');
        expect(scrollRoot).not.toBeNull();
        expect(scrollRoot?.getAttribute('data-layout-mode')).toBe('accordion');
        expect(scrollRoot?.className).toContain('android-scroll');
        expect(scrollRoot?.className).toContain('overflow-y-auto');

        expect(container.querySelector('[data-testid="android-accordion-top-dock"]')).toBeNull();
        expect(container.querySelector('[data-testid="android-accordion-bottom-dock"]')).toBeNull();
        expect(container.querySelector('[data-testid="android-accordion-body"]')).not.toBeNull();
        expect(container.querySelector('section.android-music-section')).not.toBeNull();
        expect(collectPaletteUtilityOffenders(container)).toEqual([]);
    });

    it('keeps rendered Streaming (single virtualized), Folia, and Local library views free of hardcoded palette utilities', async () => {
        const singleSection: StreamingSectionBlock = {
            id: 'bandcamp-albums',
            providerId: 'bandcamp',
            providerLabel: 'Bandcamp',
            providerMark: { color: '#1da0c3', letter: 'B' },
            title: 'Collection',
            items: [
                {
                    collection: makeCollection('bc-single-1', 'bandcamp'),
                    providerId: 'bandcamp',
                    providerLabel: 'Bandcamp',
                    providerMark: { color: '#1da0c3', letter: 'B' },
                    subtitle: 'Artist A',
                    groupTag: 'album',
                },
            ],
            totalCount: 5,
            hasMore: true,
            isLoading: false,
            error: false,
            signedIn: true,
            needsSignIn: false,
        };

        await act(async () => {
            root.render(
                React.createElement(AndroidStreamingSectionList, {
                    sections: [singleSection],
                    columns: 2,
                    layoutMode: 'accordion',
                    expandedCarouselSectionId: null,
                    onExpandedCarouselSectionChange: vi.fn(),
                    hasMiniPlayer: false,
                    useLeftRail: false,
                    showSourceBadges: true,
                    selectedCollection: null,
                    onSelectCollection: vi.fn(),
                    onTriggerWebLogin: vi.fn(),
                    onTriggerQrLogin: vi.fn(),
                    onTriggerCookieLogin: vi.fn(),
                    onRefresh: vi.fn(),
                }),
            );
        });
        expect(container.querySelector('[data-layout-mode="single"]')).not.toBeNull();
        expect(collectPaletteUtilityOffenders(container)).toEqual([]);

        await act(async () => {
            root.render(
                React.createElement(AndroidFoliaPlaylistsView, {
                    playlists: [],
                    localSongs: [],
                    columns: 2,
                    selectedCollection: null,
                    hasMiniPlayer: false,
                    useLeftRail: false,
                    onSelectCollection: vi.fn(),
                    onRefreshPlaylists: vi.fn(),
                }),
            );
        });
        expect(container.querySelector('[data-testid="android-folia-view"]')).not.toBeNull();
        expect(collectPaletteUtilityOffenders(container)).toEqual([]);

        await act(async () => {
            root.render(
                React.createElement(AndroidLocalLibraryView, {
                    localSongs: [],
                    columns: 2,
                    isBusy: false,
                    selectedCollection: null,
                    hasMiniPlayer: false,
                    useLeftRail: false,
                    onSelectCollection: vi.fn(),
                    onImportFolder: vi.fn(),
                    onRescanFolders: vi.fn(),
                }),
            );
        });
        expect(container.querySelector('[data-testid="android-local-view"]')).not.toBeNull();
        expect(collectPaletteUtilityOffenders(container)).toEqual([]);
    });

    it('falls back settingsTokens to rgba values when CSS.supports rejects color-mix()', () => {
        const originalCss = globalThis.CSS;
        const supports = vi.fn(() => false);
        Object.defineProperty(globalThis, 'CSS', { value: { supports }, configurable: true });
        try {
            const daylight = settingsTokens(true) as Record<string, string>;
            const dark = settingsTokens(false) as Record<string, string>;
            for (const key of ['--st-t2', '--st-t3', '--st-line', '--st-line2', '--st-fill', '--st-fill2', '--st-track']) {
                expect(daylight[key]).toMatch(/^rgba\(24, 24, 27,/);
                expect(dark[key]).toMatch(/^rgba\(244, 244, 245,/);
                expect(daylight[key]).not.toContain('color-mix(');
                expect(dark[key]).not.toContain('color-mix(');
            }
        } finally {
            Object.defineProperty(globalThis, 'CSS', { value: originalCss, configurable: true });
        }
    });

    it('provides solid non-color-mix fallbacks for WebView <= 110 and dynamic color-mix tokens behind @supports', () => {
        const css = readCss('android.css');
        const rootBodies = extractRuleBodies(css, /^\.android-touch-home\s*\{/gm);
        const daylightBodies = extractRuleBodies(css, /^\.android-touch-home\.is-daylight\s*\{/gm);
        const supportsBodies = extractRuleBodies(css, /@supports\s*\(color:\s*color-mix\(in srgb,\s*#000,\s*#fff\)\)\s*\{/g);

        expect(rootBodies.length).toBeGreaterThan(0);
        expect(daylightBodies.length).toBeGreaterThan(0);
        expect(supportsBodies.length).toBeGreaterThan(0);

        const baseRoot = rootBodies[0];
        const baseDaylight = daylightBodies[0];
        const modernSupports = supportsBodies.join('\n');

        for (const token of [
            '--android-ink',
            '--android-ink-soft',
            '--android-ink-faint',
            '--android-paper',
            '--android-hairline',
            '--android-rule',
            '--android-fill-soft',
            '--android-fill-active',
            '--android-fill-pressed',
            '--android-accent',
            '--android-wall',
        ]) {
            expect(baseRoot, `${token} 应当在基础层有不依赖 color-mix() 的回退`).toContain(`${token}:`);
        }

        expect(baseRoot).not.toContain('color-mix(');
        expect(baseDaylight).not.toContain('color-mix(');
        expect(baseRoot).toMatch(/background-color:\s*var\(--bg-color,\s*#070707\);/);
        expect(modernSupports).toContain('color-mix(in srgb,');

        // Gallery layer must avoid expensive backdrop-filter / will-change paint overhead.
        const libraryCss = readCss('androidLibrary.css');
        expect(libraryCss).not.toContain('backdrop-filter');
        expect(libraryCss).not.toContain('will-change');
    });

    it('forwards panelProps onto all 5 AndroidStreamingSectionList root branches and keeps catalog CSS descendant-scoped without tablet header height jumps', async () => {
        const panelProps: React.HTMLAttributes<HTMLDivElement> = {
            id: 'streaming-panel-playlists',
            role: 'tabpanel',
            'aria-labelledby': 'streaming-tab-playlists',
        };
        const makeSection = (id: string, providerId: 'bandcamp' | 'netease', title: string): StreamingSectionBlock => ({
            id,
            providerId,
            providerLabel: providerId === 'bandcamp' ? 'Bandcamp' : 'NetEase',
            providerMark: { color: providerId === 'bandcamp' ? '#1da0c3' : '#e60026', letter: providerId[0].toUpperCase() },
            title,
            items: [
                {
                    collection: makeCollection(`${id}-item`, providerId),
                    providerId,
                    providerLabel: providerId === 'bandcamp' ? 'Bandcamp' : 'NetEase',
                    providerMark: { color: providerId === 'bandcamp' ? '#1da0c3' : '#e60026', letter: providerId[0].toUpperCase() },
                    subtitle: 'Artist',
                    groupTag: 'album',
                },
            ],
            totalCount: 1,
            isLoading: false,
            error: false,
            signedIn: true,
            needsSignIn: false,
        });
        const secA = makeSection('sec-a', 'bandcamp', 'Collection');
        const secB = makeSection('sec-b', 'netease', 'Playlists');

        const baseProps = {
            columns: 2,
            expandedCarouselSectionId: null as string | null,
            onExpandedCarouselSectionChange: vi.fn(),
            hasMiniPlayer: false,
            useLeftRail: true,
            showSourceBadges: true,
            selectedCollection: null,
            onSelectCollection: vi.fn(),
            onTriggerWebLogin: vi.fn(),
            onTriggerQrLogin: vi.fn(),
            onTriggerCookieLogin: vi.fn(),
            onRefresh: vi.fn(),
            panelProps,
        };

        const cases: Array<{ label: string; props: React.ComponentProps<typeof AndroidStreamingSectionList>; expectedMode: string | null }> = [
            { label: 'empty', props: { ...baseProps, sections: [], layoutMode: 'accordion' }, expectedMode: null },
            { label: 'single', props: { ...baseProps, sections: [secA], layoutMode: 'accordion' }, expectedMode: 'single' },
            { label: 'accordion', props: { ...baseProps, sections: [secA, secB], layoutMode: 'accordion' }, expectedMode: 'accordion' },
            { label: 'carousel-expanded', props: { ...baseProps, sections: [secA, secB], layoutMode: 'carousel', expandedCarouselSectionId: secA.id }, expectedMode: 'carousel-expanded' },
            { label: 'carousel', props: { ...baseProps, sections: [secA, secB], layoutMode: 'carousel' }, expectedMode: 'carousel' },
        ];

        for (const testCase of cases) {
            await act(async () => {
                root.render(React.createElement(AndroidStreamingSectionList, testCase.props));
            });
            const rootEl = container.firstElementChild as HTMLElement | null;
            expect(rootEl, `${testCase.label} root should exist`).not.toBeNull();
            expect(rootEl?.getAttribute('role'), `${testCase.label} role`).toBe('tabpanel');
            expect(rootEl?.getAttribute('id'), `${testCase.label} id`).toBe('streaming-panel-playlists');
            expect(rootEl?.getAttribute('aria-labelledby'), `${testCase.label} aria-labelledby`).toBe('streaming-tab-playlists');
            expect(rootEl?.getAttribute('data-layout-mode'), `${testCase.label} layout mode`).toBe(testCase.expectedMode);
        }

        const libraryCss = readCss('androidLibrary.css');
        expect(libraryCss).not.toContain('.android-catalog > .android-scroll');
        expect(libraryCss).not.toContain('.android-catalog > :is(.android-scroll, .android-carousel-expanded)');
        expect(libraryCss).toContain('.android-touch-home .android-catalog .android-scroll .android-accordion-bar.is-expanded::after');
        expect(libraryCss).toContain('.android-touch-home .android-catalog .android-scroll > .android-library-empty');
        expect(libraryCss).toContain('--android-gutter: 20px;');
        expect(libraryCss).toContain('.android-touch-home .android-detail.is-split .android-detail-header');

        const androidCss = readCss('android.css');
        expect(androidCss).not.toMatch(/^\.android-home-header:not\(\.has-subtabs\)\s*\{/m);
        expect(androidCss).toContain('.android-touch-home[data-android-viewport="phone-portrait"] .android-home-header');
    });
});
