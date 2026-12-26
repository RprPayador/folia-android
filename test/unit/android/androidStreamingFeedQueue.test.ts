import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { UnifiedSong } from '../../../src/types';
import type { ProviderCollection, ProviderExploreSection } from '../../../src/types/onlineMusic';
import {
    collectBandcampFeedQueue,
    playBandcampFeedQueue,
    resolveBandcampFeaturedSong,
} from '../../../src/components/android/bandcampFeedQueue';
import {
    isBandcampMusicFeedSection,
    isProviderFeedSection,
} from '../../../src/components/android/AndroidStreamingSectionList';
import {
    buildExploreSectionBlocks,
    orderSoundCloudExploreSections,
    splitExploreSectionEntries,
} from '../../../src/components/android/useAndroidStreamingFeeds';
import { readLatestMusicFeed, readOlderMusicFeedPage } from '../../../src/components/android/useBandcampMusicFeed';

// Unit tests for the Stage 2 feed work: WebView 110 solid CSS fallbacks, the sticky expanded accordion bar,
// SoundCloud's Feed songs / reading order, and Bandcamp's one-song-per-album queue extraction.

const readCss = (relativePath: string): string => (
    readFileSync(path.resolve(process.cwd(), relativePath), 'utf8')
);

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every declaration body of the exact selector (a selector may be declared more than once). */
const ruleBodies = (css: string, selector: string): string[] => {
    const pattern = new RegExp(`${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`, 'g');
    const bodies: string[] = [];
    for (const match of css.matchAll(pattern)) bodies.push(match[1]);
    return bodies;
};

const song = (id: string, name: string): UnifiedSong => ({
    id,
    name,
    artists: [{ id: 'a', name: 'Artist' }],
    album: { id: 'al', name: 'Album' },
    durationMs: 180_000,
    sourceRef: { kind: 'online', providerId: 'bandcamp', mediaId: id },
});

const album = (id: string, featuredTrackId?: string): ProviderCollection => ({
    providerId: 'bandcamp',
    id,
    name: `Album ${id}`,
    type: 'album',
    ...(featuredTrackId
        ? { providerData: { featuredTrack: { id: featuredTrackId } } }
        : {}),
});

describe('Music Feed latest and older page merging', () => {
    const releases = (start: number, count: number) => Array.from({ length: count }, (_, index) => ({
        kind: 'collection' as const, collection: album(`bc:a:${start + index}`),
    }));

    it('returns every genuinely new latest entry and deduplicates overlap without remainder rotation', async () => {
        const previous = { items: releases(10, 12), cursor: 'mf:500' };
        const read = vi.fn(async (cursor: string) => cursor === 'mf:'
            ? { items: [...releases(30, 3), ...releases(20, 2)], moreCursor: 'mf:900' }
            : { items: releases(10, 12), moreCursor: 'mf:500' });
        const latest = await readLatestMusicFeed(previous, read);
        expect(latest).toEqual(releases(30, 3));
        expect(read.mock.calls).toEqual([['mf:']]);
        expect(previous.cursor).toBe('mf:500');
    });

    it('returns no replacements when latest has no new entries', async () => {
        const previous = { items: releases(10, 4), cursor: 'mf:500' };
        const read = vi.fn(async () => ({ items: releases(10, 4), moreCursor: 'mf:500' }));
        await expect(readLatestMusicFeed(previous, read)).resolves.toEqual([]);
        expect(read).toHaveBeenCalledExactlyOnceWith('mf:');
    });

    it('appends a real older page, preserves order and stops on a repeated cursor', async () => {
        const previous = { items: releases(10, 4), cursor: 'mf:500' };
        const read = vi.fn(async () => ({
            items: [...releases(12, 2), ...releases(5, 5)],
            moreCursor: 'mf:500',
        }));
        const next = await readOlderMusicFeedPage(previous, read);
        expect(next.items).toEqual([...releases(10, 4), ...releases(5, 5)]);
        expect(next.cursor).toBeUndefined();
        expect(previous.items).toEqual(releases(10, 4));
        expect(read).toHaveBeenCalledExactlyOnceWith('mf:500');
        const stopped = vi.fn();
        await expect(readOlderMusicFeedPage(next, stopped)).resolves.toEqual(next);
        expect(stopped).not.toHaveBeenCalled();
    });

    it('does not hide a failed page read', async () => {
        await expect(readOlderMusicFeedPage(
            { items: releases(10, 4), cursor: 'mf:500' },
            () => Promise.reject(new Error('offline')),
        )).rejects.toThrow('offline');
    });
});

describe('Bravais seam menu and accordion bar CSS (WebView 110)', () => {
    it('keeps the Bravais "..." menu opaque without color-mix and restores color-mix only inside @supports', () => {
        const collection = readCss('src/library/suites/bravais/bravaisCollection.css');
        const menuBodies = ruleBodies(collection, '.bravais-seam-menu');
        expect(menuBodies.some(body => /background:\s*#1c1b1a/.test(body))).toBe(true);
        expect(menuBodies.some(body => /box-shadow:\s*0 0 0 1px rgba\(128, 128, 128, 0\.28\)/.test(body))).toBe(true);
        // 日光下也有不透明实底。
        expect(ruleBodies(collection, '.bravais-root.is-daylight .bravais-seam-menu')
            .some(body => /background:\s*#f4f2ee/.test(body))).toBe(true);

        // 桌面端仍在 @supports 里拿回原来的动态混色。
        const supportsStart = collection.indexOf('@supports (color: color-mix(in srgb, #000, #fff))');
        expect(supportsStart).toBeGreaterThan(-1);
        const supportsBlock = collection.slice(supportsStart);
        expect(supportsBlock).toContain(
            'background: color-mix(in srgb, var(--bg-color, #070707) 92%, var(--text-primary, #f7f4ee));',
        );
        expect(supportsBlock).toContain(
            'box-shadow: 0 0 0 1px color-mix(in srgb, currentColor 14%, transparent), 0 12px 32px rgb(0 0 0 / 34%);',
        );

        // 分隔线、悬停底、按下态、危险项都有非 color-mix 的回退。
        const rule = ruleBodies(collection, '.bravais-seam-menu:not(.is-home) > .bravais-seam-menu-rule');
        expect(rule.some(body => /background:\s*rgba\(128, 128, 128, 0\.28\)/.test(body))).toBe(true);
        const hover = ruleBodies(collection, '.bravais-focus-menu button:hover');
        expect(hover.some(body => /background:\s*rgba\(128, 128, 128, 0\.16\)/.test(body))).toBe(true);
        const danger = ruleBodies(collection, '.bravais-focus-menu button.is-danger');
        expect(danger.some(body => /color:\s*#f87171/.test(body))).toBe(true);
    });

    it('keeps the home tool menu (is-home) opaque without color-mix', () => {
        const home = readCss('src/library/suites/bravais/bravaisHome.css');
        const bodies = ruleBodies(home, '.bravais-seam-menu.is-home');
        expect(bodies.some(body => /background:\s*#1c1b1a/.test(body))).toBe(true);
        expect(bodies.some(body => /box-shadow:\s*0 0 0 1px rgba\(128, 128, 128, 0\.28\)/.test(body))).toBe(true);
        expect(ruleBodies(home, '.bravais-root.is-daylight .bravais-seam-menu.is-home')
            .some(body => /background:\s*#f4f2ee/.test(body))).toBe(true);
        expect(ruleBodies(home, '.bravais-seam-menu-rule')
            .some(body => /background:\s*rgba\(128, 128, 128, 0\.28\)/.test(body))).toBe(true);
        expect(ruleBodies(home, '.bravais-seam-menu.is-home button.is-pressed')
            .some(body => /background:\s*rgba\(128, 128, 128, 0\.16\)/.test(body))).toBe(true);

        const supportsBlock = home.slice(home.indexOf('@supports (color: color-mix(in srgb, #000, #fff))'));
        expect(supportsBlock).toContain(
            'background: color-mix(in srgb, var(--bg-color, #070707) 92%, var(--text-primary, #f7f4ee));',
        );
    });

    it('pins the expanded accordion bar with a sticky, fully opaque background in both themes', () => {
        const css = readCss('src/components/android/android.css');
        const expanded = ruleBodies(css, '.android-accordion-bar.is-expanded');
        expect(expanded.some(body => /position:\s*sticky/.test(body))).toBe(true);
        expect(expanded.some(body => /top:\s*0/.test(body))).toBe(true);
        expect(expanded.some(body => /z-index:\s*15/.test(body))).toBe(true);
        expect(expanded.some(body => /background:\s*#1c1b1a/.test(body))).toBe(true);
        expect(ruleBodies(css, '.android-touch-home.is-daylight .android-accordion-bar.is-expanded')
            .some(body => /background:\s*#e6e5e2/.test(body))).toBe(true);
        // 吸顶栏上方那道内边距也要盖住。
        expect(ruleBodies(css, '.android-accordion-bar.is-expanded::before')
            .some(body => /background:\s*inherit/.test(body))).toBe(true);
    });
});

describe('SoundCloud explore feed', () => {
    const collectionEntry = (id: string) => ({
        kind: 'collection' as const,
        collection: { providerId: 'soundcloud' as const, id, name: `Card ${id}`, type: 'playlist' },
        subtitle: `by ${id}`,
    });

    const sections: ProviderExploreSection[] = [
        { id: 'soundcloud-feed', title: 'Feed', items: [
            { kind: 'song', song: song('sc:t:1', 'Feed One'), subtitle: 'posted by Koto' },
            { kind: 'song', song: song('sc:t:2', 'Feed Two') },
        ], moreCursor: 'stream:next' },
        { id: 'sc-sel-albums-for-you', title: 'Albums for you', items: [collectionEntry('al-1')] },
        { id: 'sc-sel-your-discoveries', title: 'Your discoveries', items: [collectionEntry('d-1')] },
        { id: 'sc-sel-mix', title: 'Mix', items: [collectionEntry('mix-1')] },
        { id: 'sc-sel-liked-by', title: 'Liked by', items: [collectionEntry('l-1')] },
        { id: 'sc-sel-more-of-what-you-like', title: 'More of what you like', items: [collectionEntry('m-1')] },
    ];

    it('orders SoundCloud sections Mix, More of what you like, Albums, Liked by, Discoveries, Feed', () => {
        expect(orderSoundCloudExploreSections(sections).map(section => section.id)).toEqual([
            'sc-sel-mix',
            'sc-sel-more-of-what-you-like',
            'sc-sel-albums-for-you',
            'sc-sel-liked-by',
            'sc-sel-your-discoveries',
            'soundcloud-feed',
        ]);
    });

    it('keeps song entries as songs (not dropped) while collection entries stay cards', () => {
        const blocks = buildExploreSectionBlocks({
            providerId: 'soundcloud',
            providerLabel: 'SoundCloud',
            providerMark: { letter: 'S', color: '#ff5500' },
            sections,
            fallbackTitle: 'Discover',
        });
        const feed = blocks.find(block => block.id === 'soundcloud-feed');
        expect(feed).toBeDefined();
        expect(feed?.items).toEqual([]);
        expect(feed?.songs?.map(item => item.song.name)).toEqual(['Feed One', 'Feed Two']);
        expect(feed?.songs?.[0]?.subtitle).toBe('posted by Koto');
        expect(feed?.moreCursor).toBe('stream:next');

        const mix = blocks.find(block => block.id === 'sc-sel-mix');
        expect(mix?.items.map(item => item.collection.id)).toEqual(['mix-1']);
        expect(mix?.songs).toEqual([]);
    });

    it('splits a mixed section without losing either kind', () => {
        const split = splitExploreSectionEntries(
            [
                { kind: 'song', song: song('sc:t:9', 'Song') },
                collectionEntry('c-9'),
            ],
            'soundcloud',
            'SoundCloud',
            { letter: 'S', color: '#ff5500' },
        );
        expect(split.songs.map(item => item.song.id)).toEqual(['sc:t:9']);
        expect(split.items.map(item => item.collection.id)).toEqual(['c-9']);
    });
});

describe('Bandcamp Music Feed queue (one song per album)', () => {
    it('prefers the featured-track hint and does not read the album when the detail resolves', async () => {
        const getSongDetail = vi.fn(async (id: string | number) => song(String(id), 'Featured'));
        const getAlbumTracks = vi.fn(async () => ({ items: [song('bc:t:other', 'Other')], hasMore: false, nextOffset: 1 }));

        const resolved = await resolveBandcampFeaturedSong(album('al-1', 'bc:t:feat'), {
            getSongDetail,
            getAlbumTracks,
        });
        expect(resolved?.name).toBe('Featured');
        expect(getSongDetail).toHaveBeenCalledWith('bc:t:feat');
        expect(getAlbumTracks).not.toHaveBeenCalled();
    });

    it('falls back to the album tracks and picks the matching featured id, else the first playable song', async () => {
        const tracks = [song('bc:t:first', 'First'), song('bc:t:feat', 'Matched'), song('bc:t:third', 'Third')];
        const getAlbumTracks = vi.fn(async () => ({ items: tracks, hasMore: false, nextOffset: tracks.length }));
        const getSongDetail = vi.fn(async () => null);

        const matched = await resolveBandcampFeaturedSong(album('al-2', 'bc:t:feat'), { getSongDetail, getAlbumTracks });
        expect(matched?.name).toBe('Matched');

        const first = await resolveBandcampFeaturedSong(album('al-3', 'bc:t:missing'), { getSongDetail, getAlbumTracks });
        expect(first?.name).toBe('First');
    });

    it('builds the queue in feed order, deduplicated, skipping albums with nothing playable', async () => {
        const deps = {
            getSongDetail: vi.fn(async (id: string | number) => (
                id === 'bc:t:empty' ? null : song(String(id), `Song ${String(id)}`)
            )),
            getAlbumTracks: vi.fn(async (collection: ProviderCollection) => {
                if (collection.id === 'al-empty') {
                    return { items: [], hasMore: false, nextOffset: 0 };
                }
                return { items: [song(`${collection.id}-track`, `Track ${collection.id}`)], hasMore: false, nextOffset: 1 };
            }),
        };

        const queue = await collectBandcampFeedQueue(
            [
                album('al-1', 'bc:t:1'),
                album('al-empty', 'bc:t:empty'),
                album('al-2', 'bc:t:2'),
                album('al-1-dup', 'bc:t:1'),
            ],
            deps,
            4,
        );
        expect(queue.map(item => item.name)).toEqual(['Song bc:t:1', 'Song bc:t:2']);
    });

    it('caps how many albums are resolved at once', async () => {
        let inFlight = 0;
        let peak = 0;
        const startedIds: string[] = [];
        const resolvers = new Map<string, () => void>();
        const deps = {
            getSongDetail: async (id: string | number) => {
                const key = String(id);
                startedIds.push(key);
                inFlight += 1;
                peak = Math.max(peak, inFlight);
                await new Promise<void>(resolve => {
                    resolvers.set(key, resolve);
                });
                inFlight -= 1;
                return song(key, `Song ${key}`);
            },
            getAlbumTracks: async () => ({ items: [], hasMore: false, nextOffset: 0 }),
        };
        const queuePromise = collectBandcampFeedQueue(
            Array.from({ length: 9 }, (_, index) => album(`al-${index}`, `bc:t:${index}`)),
            deps,
            4,
        );

        await vi.waitFor(() => {
            expect(resolvers.size).toBe(4);
        });
        expect(inFlight).toBe(4);
        expect(peak).toBe(4);
        expect(startedIds).toEqual(['bc:t:0', 'bc:t:1', 'bc:t:2', 'bc:t:3']);

        for (const batch of [
            ['bc:t:3', 'bc:t:1', 'bc:t:2', 'bc:t:0'],
            ['bc:t:7', 'bc:t:5', 'bc:t:6', 'bc:t:4'],
            ['bc:t:8'],
        ]) {
            await vi.waitFor(() => {
                for (const id of batch) {
                    expect(resolvers.has(id)).toBe(true);
                }
            });
            expect(inFlight).toBeLessThanOrEqual(4);
            for (const id of batch) {
                const resolve = resolvers.get(id);
                resolvers.delete(id);
                if (resolve) resolve();
            }
        }

        const queue = await queuePromise;
        expect(queue).toHaveLength(9);
        expect(peak).toBe(4);
        expect(queue.map(item => item.id)).toEqual(
            Array.from({ length: 9 }, (_, index) => `bc:t:${index}`),
        );
    });

    it('starts playback from the first song with the whole queue as context', async () => {
        const onPlaySong = vi.fn();
        const deps = {
            getSongDetail: async (id: string | number) => song(String(id), `Song ${String(id)}`),
            getAlbumTracks: async () => ({ items: [], hasMore: false, nextOffset: 0 }),
        };
        const queue = await playBandcampFeedQueue(
            [album('al-1', 'bc:t:1'), album('al-2', 'bc:t:2')],
            onPlaySong,
            deps,
        );
        expect(queue.map(item => item.name)).toEqual(['Song bc:t:1', 'Song bc:t:2']);
        expect(onPlaySong).toHaveBeenCalledTimes(1);
        expect(onPlaySong).toHaveBeenCalledWith(queue[0], queue);
    });

    it('does not start playback when no album yields a playable song', async () => {
        const onPlaySong = vi.fn();
        await playBandcampFeedQueue(
            [album('al-empty', 'bc:t:empty')],
            onPlaySong,
            {
                getSongDetail: async () => null,
                getAlbumTracks: async () => ({ items: [], hasMore: false, nextOffset: 0 }),
            },
        );
        expect(onPlaySong).not.toHaveBeenCalled();
    });

    it('recognizes only the feed sections that own their refresh / queue actions', () => {
        expect(isProviderFeedSection({ id: 'rec:soundcloud:soundcloud-feed' })).toBe(true);
        expect(isProviderFeedSection({ id: 'rec:bandcamp:bandcamp-music-feed' })).toBe(true);
        expect(isProviderFeedSection({ id: 'rec:bandcamp:bandcamp-discover' })).toBe(false);
        expect(isBandcampMusicFeedSection({ id: 'rec:bandcamp:bandcamp-music-feed' })).toBe(true);
        expect(isBandcampMusicFeedSection({ id: 'rec:soundcloud:soundcloud-feed' })).toBe(false);
    });
});
