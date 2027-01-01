import { expect, test, type Page } from '@playwright/test';
import { waitForAnimationFrames } from '../../helpers/deterministicWait';
import {
    ANDROID_VIEWPORTS,
    encodeHtmlAttr,
    ensureAccordionExpanded,
    setupAndroidSession,
    waitForAndroidHome,
    wakePlayerHudAndClick,
} from './helpers/androidFixtures';

// test/ui/android/touchLibraryAndFeedQueue.spec.ts
// Verifies responsive touch-library layout geometry across 390x844, 844x390, and 1024x768
// (zero horizontal overflow, touch targets, non-overlapping gallery cards, sticky accordion bar,
// carousel overview/expanded mode), plus SoundCloud Feed queue & Bandcamp Music Feed pagination/queue.

const measureLayoutGeometry = async (page: Page, label: string) => {
    const result = await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>('[data-testid="android-home-surface"]');
        const box = (selector: string) => {
            const element = document.querySelector<HTMLElement>(selector);
            if (!element) return null;
            const rect = element.getBoundingClientRect();
            return {
                left: Math.round(rect.left),
                right: Math.round(rect.right),
                top: Math.round(rect.top),
                bottom: Math.round(rect.bottom),
                width: Math.round(rect.width),
                overflow: element.scrollWidth - element.clientWidth,
            };
        };
        const doc = document.documentElement;
        const hero = document.querySelector<HTMLElement>('[data-testid="android-collection-detail"] .android-detail-hero');
        const heroSlot = hero?.parentElement ?? null;
        const detailEl = document.querySelector<HTMLElement>('[data-testid="android-collection-detail"]');
        const detailBg = detailEl ? getComputedStyle(detailEl).backgroundColor : null;

        const cardOverflows: string[] = [];
        document.querySelectorAll<HTMLElement>('.android-gallery-grid').forEach(grid => {
            const cards = Array.from(grid.querySelectorAll<HTMLElement>('.android-gallery-card'));
            const rects = cards.map(card => ({ card, rect: card.getBoundingClientRect() }));
            for (const { card, rect } of rects) {
                if (rect.width === 0) continue;
                if (card.scrollWidth - card.clientWidth > 1) {
                    cardOverflows.push(`scroll:${Math.round(card.scrollWidth)}>${Math.round(card.clientWidth)}`);
                }
            }
            for (let i = 0; i < rects.length; i += 1) {
                for (let j = i + 1; j < rects.length; j += 1) {
                    const a = rects[i].rect;
                    const b = rects[j].rect;
                    const sameRow = a.top < b.bottom - 2 && b.top < a.bottom - 2;
                    if (sameRow && a.left < b.left && a.right > b.left + 1) {
                        cardOverflows.push(`overlap:${Math.round(a.right)}>${Math.round(b.left)}`);
                    }
                }
            }
        });

        const truncatedSubTabs: string[] = [];
        document.querySelectorAll<HTMLElement>('[data-testid="android-streaming-subtabs"] [role="tab"]').forEach(tab => {
            if (tab.scrollWidth - tab.clientWidth > 1) {
                truncatedSubTabs.push(`${tab.textContent?.trim() ?? ''} (${tab.scrollWidth}>${tab.clientWidth})`);
            }
        });

        const small: string[] = [];
        if (root) {
            root.querySelectorAll<HTMLElement>('button').forEach(button => {
                const rect = button.getBoundingClientRect();
                if (rect.width === 0 || rect.height === 0) return;
                const minHeight = button.classList.contains('android-subtab')
                    ? 34
                    : button.classList.contains('android-home-trigger')
                        ? 38
                        : 40;
                if (rect.height < minHeight || rect.width < 40) {
                    small.push(`${button.getAttribute('data-testid') ?? button.getAttribute('aria-label') ?? button.className.slice(0, 40)} ${Math.round(rect.width)}x${Math.round(rect.height)}`);
                }
            });
        }

        return {
            docScrollWidth: doc.scrollWidth,
            docClientWidth: doc.clientWidth,
            rootScrollWidth: root?.scrollWidth ?? 0,
            rootClientWidth: root?.clientWidth ?? 0,
            small,
            cardOverflows,
            truncatedSubTabs,
            detailBg,
            heroOverflow: hero && heroSlot ? Math.round(hero.offsetHeight - heroSlot.clientHeight) : null,
            header: {
                title: box('.android-home-title'),
                subtabs: box('[data-testid="android-streaming-subtabs"]'),
                search: box('[data-testid="android-header-search-btn"]'),
            },
        };
    });

    const sameRow = (a: { top: number; bottom: number }, b: { top: number; bottom: number }) => a.top < b.bottom && b.top < a.bottom;
    if (result.header.title && result.header.subtabs && sameRow(result.header.title, result.header.subtabs)) {
        expect(result.header.title.right, `${label}: title overlaps subtabs`).toBeLessThanOrEqual(result.header.subtabs.left);
    }
    if (result.header.subtabs && result.header.search && sameRow(result.header.subtabs, result.header.search)) {
        expect(result.header.subtabs.right, `${label}: subtabs overlap search`).toBeLessThanOrEqual(result.header.search.left);
    }
    if (result.header.title) {
        expect(result.header.title.overflow, `${label}: title truncated`).toBeLessThanOrEqual(1);
    }
    expect(result.small, `${label}: touch targets below minimum`).toEqual([]);
    expect(result.cardOverflows, `${label}: gallery card overflow/overlap`).toEqual([]);
    expect(result.truncatedSubTabs, `${label}: subtab truncated`).toEqual([]);
    if (result.detailBg) {
        expect(result.detailBg, `${label}: detail background transparent`).not.toBe('rgba(0, 0, 0, 0)');
        expect(result.detailBg, `${label}: detail background transparent`).not.toBe('transparent');
    }
    expect(result.heroOverflow ?? 0, `${label}: detail hero overflows virtual slot`).toBeLessThanOrEqual(0);
    expect(result.docScrollWidth, `${label}: document horizontal overflow`).toBeLessThanOrEqual(result.docClientWidth);
    expect(result.rootScrollWidth, `${label}: root horizontal overflow`).toBeLessThanOrEqual(result.rootClientWidth);
};

const assertPlaybackQueue = async (page: Page, expectedCurrent: string, expectedQueue: string[]) => {
    const overlay = page.getByTestId('android-player-overlay');
    await overlay.waitFor({ state: 'visible', timeout: 15_000 });
    const trackTitle = page.locator('[data-testid="android-fullscreen-track-title"]:visible, [data-testid="android-split-stage-left"] h2:visible').first();
    await expect(trackTitle).toHaveText(expectedCurrent, { timeout: 15_000 });

    await wakePlayerHudAndClick(page, page.getByTestId('android-queue-btn'), 15_000);
    await expect(page.getByRole('heading', { name: `队列 (${expectedQueue.length})` })).toBeVisible({ timeout: 15_000 });
    for (const name of expectedQueue) {
        await expect(page.getByRole('button').filter({ hasText: name }).first()).toBeVisible();
    }
    await page.locator('[data-testid="android-queue-sheet"] button[aria-label="关闭"]').first().click();
    await expect(page.getByTestId('android-queue-sheet')).toHaveCount(0);

    await wakePlayerHudAndClick(page, page.locator('[data-testid="android-player-back"]:visible').first(), 15_000);
    await overlay.waitFor({ state: 'hidden', timeout: 15_000 });
    await expect(page.getByTestId('android-mini-player')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-testid="android-mini-player"] .android-mini-title')).toHaveText(expectedCurrent);
};

test.describe('android-touch: touch library layout matrix & feed queue', () => {
    for (const [label, viewport] of [
        ['phone portrait 390x844', ANDROID_VIEWPORTS.phonePortrait],
        ['phone landscape 844x390', ANDROID_VIEWPORTS.phoneLandscape],
        ['tablet 1024x768', ANDROID_VIEWPORTS.tabletTouch],
    ] as const) {
        test(`${label}: layout geometry, sticky accordion, detail, and carousel overview/expanded flow`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await setupAndroidSession(page, { daylight: label === 'phone portrait 390x844' });
            await waitForAndroidHome(page);

            await measureLayoutGeometry(page, `${label} home`);

            // Phone portrait: verify expanded accordion provider header sticks cleanly to top on scroll.
            if (viewport.width === 390) {
                const accordion = page.locator('[data-testid="android-streaming-sections"][data-layout-mode="accordion"]');
                await expect(accordion).toHaveCount(1);
                const scrollInfo = await accordion.evaluate(element => {
                    const header = element.querySelector<HTMLElement>('[data-testid^="android-accordion-header-"][data-expanded="true"]');
                    const maxScroll = element.scrollHeight - element.clientHeight;
                    const containerTop = element.getBoundingClientRect().top;
                    const containerPaddingTop = parseFloat(getComputedStyle(element).paddingTop) || 0;
                    element.scrollTop = Math.min(200, Math.max(0, maxScroll));
                    const style = header ? getComputedStyle(header) : null;
                    return {
                        maxScroll,
                        scrollTop: element.scrollTop,
                        headerTopAfter: header?.getBoundingClientRect().top ?? 0,
                        expectedTop: containerTop + containerPaddingTop,
                        position: style?.position ?? '',
                        background: style?.backgroundColor ?? '',
                    };
                });
                if (scrollInfo.maxScroll > 40) {
                    expect(scrollInfo.position).toBe('sticky');
                    expect(Math.abs(scrollInfo.headerTopAfter - scrollInfo.expectedTop)).toBeLessThanOrEqual(2);
                    expect(scrollInfo.background).not.toBe('transparent');
                }
                await accordion.evaluate(element => { element.scrollTop = 0; });
            }

            // Switch tabs and open detail pane.
            await page.getByTestId('android-tab-albums').first().click();
            await measureLayoutGeometry(page, `${label} albums`);
            await page.getByTestId('android-tab-playlists').first().click();

            await page.getByTestId('android-collection-card').first().click();
            await page.getByTestId('android-collection-detail').waitFor({ state: 'visible' });
            await page.getByTestId('android-track-row').first().waitFor({ state: 'visible' });
            await measureLayoutGeometry(page, `${label} detail`);

            const backBtn = page.getByTestId('android-collection-detail-back');
            if (await backBtn.count() > 0) {
                await backBtn.first().click();
            }

            // Switch to multi-source carousel layout and verify overview -> expanded -> back.
            await page.evaluate(() => sessionStorage.setItem('android_test_streaming_layout', 'carousel'));
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 30_000 });
            await page.locator('[data-testid="android-streaming-sections"][data-layout-mode="carousel"]').waitFor({ state: 'visible', timeout: 25_000 });
            await measureLayoutGeometry(page, `${label} carousel`);

            await page.getByTestId('android-carousel-all-btn').first().click();
            await page.locator('[data-testid="android-streaming-sections"][data-layout-mode="carousel-expanded"]').waitFor({ state: 'visible' });
            await measureLayoutGeometry(page, `${label} carousel-expanded`);

            await page.getByTestId('android-carousel-back-btn').click();
            await page.locator('[data-testid="android-streaming-sections"][data-layout-mode="carousel"]').waitFor({ state: 'visible' });
        });
    }

    test('tablet 1024x768: SoundCloud Feed queue & refresh + Bandcamp one-per-album queue', async ({ page }) => {
        let soundCloudFeedRequests = 0;
        page.on('request', request => {
            if (!request.url().includes('/__folia_source_proxy/soundcloud')) return;
            if ((request.postData() ?? '').includes('/stream')) soundCloudFeedRequests += 1;
        });

        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        await setupAndroidSession(page, {
            bandcampSignedIn: true,
            soundcloudSignedIn: true,
            feedQueueMode: true,
        });
        await waitForAndroidHome(page);

        // Keep Bandcamp + SoundCloud only so Feed sections are focused.
        await page.getByTestId('android-streaming-submenu-toggle').click();
        await page.getByTestId('android-submenu-toggle-netease').click();
        await page.getByTestId('android-streaming-submenu-toggle').click();

        await page.getByTestId('android-tab-recommended').first().click();
        await expect(page.getByTestId('android-accordion-header-soundcloud')).toBeVisible();
        await expect(page.getByTestId('android-accordion-header-bandcamp')).toBeVisible();

        // 1. SoundCloud Feed: direct track list -> clicking 3rd track enqueues whole feed starting at 3rd track.
        await ensureAccordionExpanded(page, 'soundcloud');
        const feedRows = page.getByTestId('android-feed-track-row');
        await expect(feedRows).toHaveCount(4);
        const thirdTitle = await feedRows.nth(2).locator('.android-track-title').innerText();
        await feedRows.nth(2).click();

        await assertPlaybackQueue(page, thirdTitle, [
            'Neon Overpass (HLS Mix)',
            'Velvet Horizon (Go+ Edition)',
            'Rain On Shibuya Crossing',
            'Subway Drift Tape #04',
        ]);

        // Refresh button triggers a real SoundCloud stream fetch.
        await ensureAccordionExpanded(page, 'soundcloud');
        const refreshBtn = page.getByTestId('android-feed-refresh-btn').first();
        await expect(refreshBtn).toBeVisible();
        const beforeRefresh = soundCloudFeedRequests;
        await refreshBtn.click();
        await expect.poll(() => soundCloudFeedRequests).toBeGreaterThan(beforeRefresh);
        await expect(feedRows).toHaveCount(4);

        // 2. Bandcamp Music Feed: one-per-album queue resolves both featured tracks and album-page fallback.
        await ensureAccordionExpanded(page, 'bandcamp');
        const queueBtn = page.getByTestId('android-bandcamp-queue-btn').first();
        await expect(queueBtn).toBeVisible();
        await queueBtn.click();

        await assertPlaybackQueue(page, 'Foghorn Prelude', [
            'Foghorn Prelude',
            'Tram at Dusk',
            'Last Tram Home',
        ]);
    });

    test('phone portrait 390x844: Bandcamp Music Feed manual Load More pagination, refresh prepend, and error retry', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.phonePortrait);
        await setupAndroidSession(page, {
            language: 'en',
            daylight: true,
            bandcampSignedIn: true,
            soundcloudSignedIn: true,
            feedQueueMode: true,
        });

        const reads = { latest: 0, updates: [] as string[] };
        const feedState = { latestIds: Array.from({ length: 15 }, (_, idx) => idx), failNextRefresh: false };
        const makeReleases = (start: number, count: number) => Array.from({ length: count }, (_, idx) => {
            const num = start + idx;
            return {
                story_type: 'nr',
                item_type: 'a',
                tralbum_id: 55000 + num,
                band_id: 9000 + num,
                item_title: `Feed Release · ${num + 1}`,
                band_name: 'Clara Vance',
                item_url: `https://midnightlabel.bandcamp.com/album/record-${num}`,
                item_art_url: `https://f4.bcbits.com/__android_test_cover__/bc_${num}.svg`,
                num_streamable_tracks: num % 2 ? 1 : 8,
                featured_track: {
                    track_id: 66000 + num,
                    title: `Prelude ${num + 1}`,
                    duration: 180,
                    file: { 'mp3-128': `https://f4.bcbits.com/__android_test_audio__/${num}.mp3` },
                },
            };
        });

        // Override Bandcamp proxy for pagination/refresh/retry assertions (falls back for other endpoints).
        await page.route('**/__folia_source_proxy/bandcamp', async route => {
            const req = route.request().postDataJSON() as { url: string; body?: string };
            if (req.url.endsWith('/foliafan/feed')) {
                reads.latest += 1;
                if (feedState.failNextRefresh) {
                    feedState.failNextRefresh = false;
                    return route.fulfill({ status: 503, body: 'offline' });
                }
                const entries = feedState.latestIds.map(id => makeReleases(id, 1)[0]);
                return route.fulfill({
                    status: 200,
                    contentType: 'text/html',
                    body: `<div data-blob="${encodeHtmlAttr({ fan_data: { fan_id: 4242 }, feed_data: { stories: { oldest_story_date: 985, entries } } })}"></div>`,
                });
            }
            if (req.url.endsWith('/fan_dash_feed_updates')) {
                const cursor = new URLSearchParams(req.body ?? '').get('older_than') ?? '';
                reads.updates.push(cursor);
                return route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        stories: {
                            oldest_story_date: cursor === '985' ? 960 : 0,
                            entries: cursor === '985' ? [...makeReleases(13, 2), ...makeReleases(15, 12)] : [],
                        },
                    }),
                });
            }
            return route.fallback();
        });

        await waitForAndroidHome(page);
        await page.getByTestId('android-tab-recommended').first().click();
        await ensureAccordionExpanded(page, 'bandcamp');

        const feed = page.getByTestId('android-accordion-subsection-rec:bandcamp:bandcamp-music-feed');
        const feedCount = feed.getByTestId('android-subsection-count');
        const loadMoreBtn = feed.getByTestId('android-load-more-btn');
        const refresh = feed.getByTestId('android-feed-refresh-btn');

        await expect(feedCount).toHaveText('15');
        expect(reads.latest).toBe(1);
        expect(reads.updates).toEqual([]);

        // Scrolling to Load More MUST NOT auto-trigger older page fetch.
        await loadMoreBtn.scrollIntoViewIfNeeded();
        await expect(loadMoreBtn).toBeVisible();
        await waitForAnimationFrames(page, 4);
        expect(reads.updates).toEqual([]);

        // Explicit click loads page 1 ('985') -> deduplicated count becomes 27.
        await loadMoreBtn.click();
        await expect.poll(() => reads.updates).toEqual(['985']);
        await expect(feedCount).toHaveText('27');

        // Explicit click loads final empty page ('960') -> Load More disappears and End status renders.
        await loadMoreBtn.scrollIntoViewIfNeeded();
        await loadMoreBtn.click();
        await expect.poll(() => reads.updates).toEqual(['985', '960']);
        await expect(loadMoreBtn).toHaveCount(0);
        await expect(feed.getByRole('status')).toContainText('End of Music Feed');

        // Refresh with new items prepended.
        await page.getByTestId('android-streaming-sections').evaluate(el => { el.scrollTop = 0; });
        feedState.latestIds = [30, 27, ...feedState.latestIds];
        await refresh.click();
        await expect(feedCount).toHaveText('29');

        // Refresh failure shows alert and retry recovers cleanly without losing loaded items.
        feedState.failNextRefresh = true;
        await refresh.click();
        await expect(feed.getByRole('alert')).toBeVisible();
        await feed.getByRole('alert').getByRole('button').click();
        await expect(feed.getByRole('alert')).toHaveCount(0);
        await expect(feedCount).toHaveText('29');
    });

    test('phone portrait 390x844: Bandcamp Discover manual Load More pagination, error retry, and end status', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.phonePortrait);
        await setupAndroidSession(page, {
            language: 'en',
            daylight: true,
            bandcampSignedIn: true,
            soundcloudSignedIn: true,
            feedQueueMode: true,
        });

        const discoverCursors: string[] = [];
        let failNextDiscoverPage = true;
        const makeDiscoverResults = (start: number, count: number) => Array.from({ length: count }, (_, idx) => {
            const num = start + idx;
            return {
                id: 77000 + num,
                result_type: 'a',
                title: `Discover Album · ${num + 1}`,
                album_artist: `Discover Artist ${num + 1}`,
                band_genre_name: 'ambient',
                band_location: 'Tokyo',
                item_url: `https://discoverlabel.bandcamp.com/album/discover-${num}`,
                art_url: `https://f4.bcbits.com/__android_test_cover__/bc_${num % 3}.svg`,
                track_count: 6,
            };
        });

        await page.route('**/__folia_source_proxy/bandcamp', async route => {
            const req = route.request().postDataJSON() as { url: string; body?: string };
            if (req.url.includes('/api/discover/1/discover_web')) {
                const payload = JSON.parse(req.body ?? '{}') as { cursor?: string };
                const cursor = payload.cursor ?? '*';
                discoverCursors.push(cursor);
                if (cursor === '*') {
                    return route.fulfill({
                        status: 200,
                        contentType: 'application/json',
                        body: JSON.stringify({
                            cursor: 'disc-page-2',
                            result_count: 18,
                            results: makeDiscoverResults(0, 12),
                        }),
                    });
                }
                if (cursor === 'disc-page-2') {
                    if (failNextDiscoverPage) {
                        failNextDiscoverPage = false;
                        return route.fulfill({ status: 503, body: 'offline' });
                    }
                    return route.fulfill({
                        status: 200,
                        contentType: 'application/json',
                        body: JSON.stringify({
                            cursor: 'disc-page-3',
                            result_count: 18,
                            results: makeDiscoverResults(12, 6),
                        }),
                    });
                }
                return route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        cursor: '',
                        result_count: 18,
                        results: [],
                    }),
                });
            }
            if (req.url.includes('/api/discover/3/') || req.url.includes('/api/hub/')) {
                return route.fulfill({ status: 503, body: 'offline' });
            }
            return route.fallback();
        });

        await waitForAndroidHome(page);
        await page.getByTestId('android-tab-recommended').first().click();
        await ensureAccordionExpanded(page, 'bandcamp');

        const discover = page.getByTestId('android-accordion-subsection-rec:bandcamp:bandcamp-discover');
        const discoverCount = discover.getByTestId('android-subsection-count');
        const loadMoreBtn = discover.getByTestId('android-load-more-btn');

        await expect(discoverCount).toHaveText('12');
        expect(discoverCursors).toEqual(['*']);

        // Scrolling to Discover's Load More button MUST NOT auto-trigger the next page fetch.
        await loadMoreBtn.scrollIntoViewIfNeeded();
        await expect(loadMoreBtn).toBeVisible();
        await waitForAnimationFrames(page, 4);
        expect(discoverCursors).toEqual(['*']);

        // First click fails with 503 -> shows alert while keeping initial 12 items, then retry recovers to 18 items.
        await loadMoreBtn.click();
        await expect.poll(() => discoverCursors).toEqual(['*', 'disc-page-2']);
        await expect(discover.getByRole('alert')).toBeVisible();
        await expect(discoverCount).toHaveText('12');

        await discover.getByTestId('android-feed-more-retry-btn').click();
        await expect.poll(() => discoverCursors).toEqual(['*', 'disc-page-2', 'disc-page-2']);
        await expect(discover.getByRole('alert')).toHaveCount(0);
        await expect(discoverCount).toHaveText('18');

        // Next click loads the final empty page -> Load More disappears and end status renders.
        await loadMoreBtn.scrollIntoViewIfNeeded();
        await loadMoreBtn.click();
        await expect.poll(() => discoverCursors).toEqual(['*', 'disc-page-2', 'disc-page-2', 'disc-page-3']);
        await expect(loadMoreBtn).toHaveCount(0);
        await expect(discover.getByRole('status')).toContainText('No more items to load.');
    });
});
