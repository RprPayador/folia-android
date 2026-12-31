import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY, waitForAppMounted } from '../helpers/appState';

// test/ui/searchResultRowTargetSize.spec.ts
// Verifies WCAG 2.2 SC 2.5.8 Target Size (Minimum) geometry for SearchResultRow
// title, multi-artist (including single-character names), and album buttons on
// both 393x851 Android and 1280x800 desktop viewports without exceeding 76px row height.

type RectSnapshot = {
    label: string;
    left: number;
    right: number;
    top: number;
    bottom: number;
    width: number;
    height: number;
};

type RowGeometrySnapshot = {
    rowRect: RectSnapshot;
    title: RectSnapshot;
    artists: RectSnapshot[];
    album: RectSnapshot | null;
};

const openSearchWithMockTracks = async (page: Page, viewport: { width: number; height: number }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(({ version, guideKey }: { version: string; guideKey: string }) => {
        localStorage.clear();
        localStorage.setItem('library_suite', 'grid');
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_library_suite_picker_seen', 'true');
        localStorage.setItem('folia_user_guide_seen', 'true');
        localStorage.setItem('folia_release_notes_seen_version', version);
        localStorage.setItem('folia_app_language', 'zh-CN');
        localStorage.setItem('last_app_view', 'home');
        localStorage.setItem('open_player_on_launch', 'false');
        localStorage.setItem('static_mode', 'true');
        localStorage.setItem(guideKey, version);
    }, { version: APP_VERSION, guideKey: GUIDE_VERSION_STORAGE_KEY });

    await page.route('**/__mock_netease__/**', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.goto('/');
    await waitForAppMounted(page);

    await page.evaluate(async () => {
        const storePath = '/src/stores/useSearchNavigationStore.ts';
        const { useSearchNavigationStore } = await import(storePath);
        useSearchNavigationStore.setState({
            isSearchOpen: true,
            searchSourceTab: 'netease',
            searchKind: 'song',
            searchQuery: '晚风',
            submittedQuery: '晚风',
            isSearching: false,
            isLoadingMore: false,
            searchError: null,
            hasMore: false,
            resultTotal: 3,
            scrollTop: 0,
            searchResults: [
                {
                    id: 'local-short',
                    isLocal: true,
                    name: '晚风',
                    artists: [
                        { id: 'artist-chenli', entityId: 'entity-chenli', name: '陈粒' },
                    ],
                    album: { id: 'album-1', entityId: 'entity-album-1', name: '小梦大半' },
                    durationMs: 245000,
                    sourceRef: { kind: 'local', mediaId: 'local-short' },
                },
                {
                    id: 'local-single-char',
                    isLocal: true,
                    name: '光',
                    artists: [
                        { id: 'artist-a', entityId: 'entity-a', name: '朴' },
                        { id: 'artist-b', entityId: 'entity-b', name: '李' },
                        { id: 'artist-c', name: '陈' },
                    ],
                    album: { id: 'album-2', entityId: 'entity-album-2', name: '梦' },
                    durationMs: 188000,
                    sourceRef: { kind: 'local', mediaId: 'local-single-char' },
                },
                {
                    id: 'local-long-truncate',
                    isLocal: true,
                    name: '这是一首非常长非常长用于在窄屏和桌面端验证单行省略号截断不会撑破七十六像素行高的测试曲目标题',
                    artists: [
                        { id: 'artist-long-1', entityId: 'entity-long-1', name: '超长歌手名称第一顺位验证单行截断效果' },
                        { id: 'artist-long-2', entityId: 'entity-long-2', name: '超长合作歌手第二顺位' },
                    ],
                    album: { id: 'album-long', entityId: 'entity-album-long', name: '超长专辑名称验证最大百分之四十五宽度与单行省略号截断' },
                    durationMs: 312000,
                    sourceRef: { kind: 'local', mediaId: 'local-long-truncate' },
                },
            ],
        });
    });

    await expect(page.getByTestId('search-workspace')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.search-row')).toHaveCount(3, { timeout: 15_000 });
};

const measureSearchRows = async (page: Page): Promise<RowGeometrySnapshot[]> => page.evaluate(() => {
    const toSnapshot = (label: string, element: Element): RectSnapshot => {
        const rect = element.getBoundingClientRect();
        return {
            label,
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
        };
    };

    const rows = Array.from(document.querySelectorAll('.search-row'));
    return rows.map((row, rowIndex) => {
        const textCol = row.querySelector('div.min-w-0.flex-1');
        if (!textCol) {
            throw new Error(`Row ${rowIndex} missing text column`);
        }
        const titleBtn = textCol.querySelector('div:first-child > button');
        const metaRow = textCol.querySelector('div:nth-child(2)');
        const artistSpan = metaRow?.querySelector('span.min-w-0.truncate');
        const artistButtons = artistSpan ? Array.from(artistSpan.querySelectorAll('button')) : [];
        const albumBtn = metaRow?.querySelector(':scope > button') ?? null;

        if (!titleBtn) {
            throw new Error(`Row ${rowIndex} missing title button`);
        }

        const artistSpanRect = artistSpan?.getBoundingClientRect() ?? null;
        const visibleArtists: RectSnapshot[] = [];
        for (let i = 0; i < artistButtons.length; i += 1) {
            const btn = artistButtons[i];
            if (!btn) continue;
            const rect = btn.getBoundingClientRect();
            const left = artistSpanRect ? Math.max(rect.left, artistSpanRect.left) : rect.left;
            const right = artistSpanRect ? Math.min(rect.right, artistSpanRect.right) : rect.right;
            const top = artistSpanRect ? Math.max(rect.top, artistSpanRect.top) : rect.top;
            const bottom = artistSpanRect ? Math.min(rect.bottom, artistSpanRect.bottom) : rect.bottom;
            const width = Math.max(0, right - left);
            const height = Math.max(0, bottom - top);
            if (width > 0 && height > 0) {
                visibleArtists.push({
                    label: `row-${rowIndex}:artist-${i}`,
                    left,
                    right,
                    top,
                    bottom,
                    width,
                    height,
                });
            }
        }

        return {
            rowRect: toSnapshot(`row-${rowIndex}`, row),
            title: toSnapshot(`row-${rowIndex}:title`, titleBtn),
            artists: visibleArtists,
            album: albumBtn ? toSnapshot(`row-${rowIndex}:album`, albumBtn) : null,
        };
    });
});

const rectsOverlap = (a: RectSnapshot, b: RectSnapshot): boolean => {
    const epsilon = 0.01;
    const horizontalOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const verticalOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return horizontalOverlap > epsilon && verticalOverlap > epsilon;
};

const assertRowTargetGeometry = (rows: RowGeometrySnapshot[]) => {
    expect(rows).toHaveLength(3);

    for (const row of rows) {
        // Row height remains strictly 76px (virtual list rowHeight={76}).
        expect(row.rowRect.height).toBeGreaterThanOrEqual(75);
        expect(row.rowRect.height).toBeLessThanOrEqual(76.5);

        const targets: RectSnapshot[] = [
            row.title,
            ...row.artists,
            ...(row.album ? [row.album] : []),
        ];

        const subpixelTolerance = 0.01;
        for (const target of targets) {
            expect(target.width, `${target.label} width >= 24px`).toBeGreaterThanOrEqual(24 - subpixelTolerance);
            expect(target.height, `${target.label} height >= 24px`).toBeGreaterThanOrEqual(24 - subpixelTolerance);
            // Single-line truncation must keep button height compact (around 24px, never wrapping to 2 lines).
            expect(target.height, `${target.label} stays single-line`).toBeLessThanOrEqual(26);
            // Button stays inside the 76px row vertical bounds.
            expect(target.top, `${target.label} top inside row`).toBeGreaterThanOrEqual(row.rowRect.top - 0.5);
            expect(target.bottom, `${target.label} bottom inside row`).toBeLessThanOrEqual(row.rowRect.bottom + 0.5);
        }

        // Pairwise non-overlapping check across title, artists, and album buttons in the row.
        for (let i = 0; i < targets.length; i += 1) {
            for (let j = i + 1; j < targets.length; j += 1) {
                const a = targets[i];
                const b = targets[j];
                if (a && b) {
                    expect(rectsOverlap(a, b), `${a.label} and ${b.label} must not overlap`).toBe(false);
                }
            }
        }

        // Title and metadata buttons must have vertical center distance >= 24px.
        const titleCenterY = (row.title.top + row.title.bottom) / 2;
        const metaTargets = [...row.artists, ...(row.album ? [row.album] : [])];
        for (const meta of metaTargets) {
            const metaCenterY = (meta.top + meta.bottom) / 2;
            expect(metaCenterY - titleCenterY, `${row.title.label} -> ${meta.label} vertical center distance >= 24px`).toBeGreaterThanOrEqual(24);
        }
    }
};

test.describe('SearchResultRow WCAG 2.2 Target Size (Minimum)', () => {
    test('393x851 Android viewport: title, single-char multi-artist, and album buttons meet >=24x24px with zero overlap inside 76px rows', async ({ page }) => {
        await openSearchWithMockTracks(page, { width: 393, height: 851 });
        const rows = await measureSearchRows(page);
        assertRowTargetGeometry(rows);
    });

    test('1280x800 desktop viewport: title, single-char multi-artist, and album buttons meet >=24x24px with zero overlap inside 76px rows', async ({ page }) => {
        await openSearchWithMockTracks(page, { width: 1280, height: 800 });
        const rows = await measureSearchRows(page);
        assertRowTargetGeometry(rows);
    });
});
