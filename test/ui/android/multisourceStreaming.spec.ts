import { expect, test, type Page } from '@playwright/test';
import {
    ANDROID_VIEWPORTS,
    dispatchAndroidBack,
    ensureAccordionExpanded,
    setupAndroidSession,
    waitForAndroidHome,
} from './helpers/androidFixtures';

// test/ui/android/multisourceStreaming.spec.ts
// Verifies Folia / Local / Multi-source Streaming (NetEase + Bandcamp + SoundCloud),
// source toggling via the collapsible submenu, Bandcamp-only auto-hiding Playlists,
// split & fullscreen collection detail with Go+ preview tags, and multi-source Search.

const toggleSourceInSubmenu = async (page: Page, providerId: 'netease' | 'bandcamp' | 'soundcloud', isPortrait: boolean) => {
    if (isPortrait) {
        const panel = page.getByTestId('android-mobile-streaming-panel');
        if (await panel.count() === 0) {
            await page.getByTestId('android-mobile-streaming-menu-trigger').click();
            await expect(panel).toBeVisible();
        }
        await page.getByTestId(`android-submenu-toggle-${providerId}`).click();
        await page.getByTestId('android-mobile-streaming-backdrop').click();
        await expect(panel).toHaveCount(0);
        return;
    }

    const submenu = page.getByTestId('android-streaming-submenu');
    if (await submenu.count() === 0) {
        await page.getByTestId('android-streaming-submenu-toggle').click();
        await expect(submenu).toBeVisible();
    }
    await page.getByTestId(`android-submenu-toggle-${providerId}`).click();
};

test.describe('android-touch: multi-source streaming, detail & search', () => {
    test('tablet 1024x768: Folia, Local, three-source tabs, Bandcamp-only hiding Playlists, and split detail with Go+ badge', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        await setupAndroidSession(page, {
            bandcampSignedIn: true,
            soundcloudSignedIn: true,
            nativeBridge: true,
        });
        await waitForAndroidHome(page);

        // 1. Folia cross-source playlists & Local views.
        await page.getByTestId('android-nav-folia').click();
        await expect(page.getByTestId('android-folia-view')).toBeVisible();

        await page.getByTestId('android-nav-local').click();
        await expect(page.getByTestId('android-local-view')).toBeVisible();

        // 2. Streaming: three sources active (NetEase + Bandcamp + SoundCloud).
        await page.getByTestId('android-nav-streaming').click();
        await expect(page.getByTestId('android-accordion-header-netease')).toBeVisible();
        await expect(page.getByTestId('android-accordion-header-soundcloud')).toBeVisible();

        // Albums / Collection tab shows Bandcamp collection + wishlist and SoundCloud albums.
        await page.getByTestId('android-tab-albums').first().click();
        await ensureAccordionExpanded(page, 'bandcamp');
        await expect(page.locator('[data-section-id="albums:bandcamp:collection"]')).toBeVisible();
        await expect(page.locator('[data-section-id="albums:bandcamp:wishlist"]')).toBeVisible();
        await ensureAccordionExpanded(page, 'soundcloud');
        await expect(page.getByTestId('android-accordion-header-soundcloud')).toHaveAttribute('aria-expanded', 'true');

        // Recommended / Feed tab renders all 3 providers cleanly.
        await page.getByTestId('android-tab-recommended').first().click();
        await expect(page.getByTestId('android-accordion-header-netease')).toBeVisible();
        await expect(page.getByTestId('android-accordion-header-bandcamp')).toBeVisible();
        await expect(page.getByTestId('android-accordion-header-soundcloud')).toBeVisible();

        // 3. Bandcamp-only mode -> Playlists tab hides automatically and Bandcamp album detail opens in split pane.
        await toggleSourceInSubmenu(page, 'netease', false);
        await toggleSourceInSubmenu(page, 'soundcloud', false);
        await expect(page.getByTestId('android-tab-playlists')).toHaveCount(0);

        await page.getByTestId('android-tab-albums').first().click();
        await expect(page.locator('[data-section-id="albums:bandcamp:collection"]')).toBeVisible();
        await page.locator('[data-testid="android-collection-card"][data-source-id="bandcamp"]').first().click();
        await expect(page.getByTestId('android-collection-detail')).toBeVisible();
        await expect(page.getByTestId('android-track-row').first()).toBeVisible();
        await expect(page.getByText('Harbor Lights')).toBeVisible();

        // Close split detail via detail back button.
        await page.getByTestId('android-collection-detail-back').click();
        await expect(page.getByTestId('android-collection-detail')).toHaveCount(0);

        // 4. SoundCloud-only mode -> Playlists tab reappears; opening SoundCloud playlist shows hydrated tracks + Go+ preview tag.
        await toggleSourceInSubmenu(page, 'soundcloud', false);
        await toggleSourceInSubmenu(page, 'bandcamp', false);
        await expect(page.getByTestId('android-tab-playlists').first()).toBeVisible();
        await page.getByTestId('android-tab-playlists').first().click();
        await expect(page.getByTestId('android-source-section-soundcloud').first()).toBeVisible();

        await page.locator('[data-testid="android-collection-card"][data-source-id="soundcloud"]').filter({ hasText: 'Tokyo Late Night Breaks' }).first().click();
        await expect(page.getByTestId('android-collection-detail')).toBeVisible();
        await expect(page.getByTestId('android-track-row').first()).toBeVisible();
        await expect(page.getByTestId('android-track-status-tag').first()).toBeVisible();

        // Close detail via Android hardware back.
        await dispatchAndroidBack(page);
        await expect(page.getByTestId('android-collection-detail')).toHaveCount(0);
    });

    test('tablet 1024x768: signed-out Bandcamp Discover heading dedup & multi-source Search (NetEase, Bandcamp, SoundCloud)', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        await setupAndroidSession(page, {
            bandcampSignedIn: false,
            soundcloudSignedIn: false,
            nativeBridge: true,
        });
        await waitForAndroidHome(page);

        // Signed-out Bandcamp in Recommended shows deduplicated heading and WebView sign-in CTA.
        await page.getByTestId('android-tab-recommended').first().click();
        await ensureAccordionExpanded(page, 'bandcamp');
        await expect(page.getByTestId('android-section-weblogin-bandcamp')).toBeVisible();

        // Multi-source Search workspace across NetEase, Bandcamp, and SoundCloud.
        await page.getByTestId('android-header-search-btn').click();
        await expect(page.getByTestId('search-workspace')).toBeVisible();

        // Clear button stays hidden when input is empty, meets >= 44px touch hitbox when populated,
        // and clears query while returning focus to search-input.
        const searchInput = page.getByTestId('search-input');
        const clearBtn = page.getByTestId('search-clear-btn');
        await expect(clearBtn).toHaveCount(0);

        await searchInput.fill('月光');
        await expect(clearBtn).toBeVisible();
        const clearBtnMetrics = await clearBtn.evaluate(el => {
            const rect = el.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            return {
                width: rect.width,
                height: rect.height,
                hitSelf: Boolean(hit && (hit === el || el.contains(hit))),
                ariaLabel: el.getAttribute('aria-label') ?? '',
            };
        });
        expect(clearBtnMetrics.width).toBeGreaterThanOrEqual(43);
        expect(clearBtnMetrics.height).toBeGreaterThanOrEqual(43);
        expect(clearBtnMetrics.hitSelf).toBe(true);
        expect(clearBtnMetrics.ariaLabel.trim().length).toBeGreaterThan(0);

        await clearBtn.click();
        await expect(searchInput).toHaveValue('');
        await expect(clearBtn).toHaveCount(0);
        await expect(searchInput).toBeFocused();

        // NetEase search
        await searchInput.fill('月光');
        await page.getByTestId('search-submit-btn').click();
        await expect(page.getByText('月光奏鸣曲 第三乐章')).toBeVisible();

        // Bandcamp anonymous search
        await page.getByTestId('search-source-tab-bandcamp').click();
        await expect(page.getByText('Harbor Lights (Bandcamp)')).toBeVisible();

        // SoundCloud search with Go+ preview badge
        await page.getByTestId('search-source-tab-soundcloud').click();
        await page.getByTestId('search-input').fill('neon');
        await page.getByTestId('search-submit-btn').click();
        await expect(page.getByText('Neon Overpass (HLS Mix)')).toBeVisible();
        await expect(page.getByText('Go+ 试听').first()).toBeVisible();

        // Close search via Android hardware back -> returns to Android home surface.
        await dispatchAndroidBack(page);
        await expect(page.getByTestId('search-workspace')).toHaveCount(0);
        await expect(page.getByTestId('android-home-surface')).toBeVisible();
    });

    test('phone portrait 390x844: Bandcamp-only source switch hides Playlists and opens fullscreen detail', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.phonePortrait);
        await setupAndroidSession(page, {
            bandcampSignedIn: true,
            soundcloudSignedIn: false,
            nativeBridge: true,
        });
        await waitForAndroidHome(page);

        await toggleSourceInSubmenu(page, 'netease', true);
        await toggleSourceInSubmenu(page, 'soundcloud', true);
        await expect(page.getByTestId('android-tab-playlists')).toHaveCount(0);

        await page.getByTestId('android-tab-albums').first().click();
        await expect(page.locator('[data-section-id="albums:bandcamp:collection"]')).toBeVisible();
        await page.locator('[data-testid="android-collection-card"][data-source-id="bandcamp"]').first().click();
        await expect(page.getByTestId('android-collection-detail')).toBeVisible();
        await expect(page.getByText('Harbor Lights')).toBeVisible();

        // Back button closes fullscreen detail cleanly.
        await page.getByTestId('android-collection-detail-back').click();
        await expect(page.getByTestId('android-collection-detail')).toHaveCount(0);

        // Re-enable NetEase and verify narrow-screen SearchWorkspace clear button + SearchResultRow
        // single-line ellipsis truncation and aria-label accessibility attributes.
        await toggleSourceInSubmenu(page, 'netease', true);
        const longTrackTitle = '月光奏鸣曲第三乐章超长副标题窄屏单行省略号截断回归测试曲目名称_LongNarrowScreenEllipsisTitleVerification';
        await page.route('**/cloudsearch**', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    code: 200,
                    result: {
                        songCount: 1,
                        songs: [
                            {
                                id: 910099,
                                name: longTrackTitle,
                                ar: [{ id: 88, name: 'Ludwig van Beethoven & Extended Chamber Ensemble' }],
                                al: { id: 89, name: 'Piano Sonatas Complete Anthology Vol. 14', picUrl: '' },
                                dt: 325000,
                                fee: 0,
                                noCopyrightRcmd: null,
                            },
                        ],
                    },
                }),
            });
        });

        await page.getByTestId('android-header-search-btn').click();
        await expect(page.getByTestId('search-workspace')).toBeVisible();

        const searchInput = page.getByTestId('search-input');
        const clearBtn = page.getByTestId('search-clear-btn');
        await expect(clearBtn).toHaveCount(0);
        await searchInput.fill('月光');
        await expect(clearBtn).toBeVisible();
        const clearRect = await clearBtn.boundingBox();
        expect(clearRect?.width ?? 0).toBeGreaterThanOrEqual(43);
        expect(clearRect?.height ?? 0).toBeGreaterThanOrEqual(43);
        await clearBtn.click();
        await expect(searchInput).toHaveValue('');
        await expect(searchInput).toBeFocused();

        await searchInput.fill('月光');
        await page.getByTestId('search-submit-btn').click();
        const firstRow = page.locator('[data-testid="search-workspace"] .search-row').first();
        await expect(firstRow).toBeVisible();
        await expect(firstRow).toContainText('月光奏鸣曲第三乐章');

        const rowAudit = await firstRow.evaluate(row => {
            const coverBtn = row.querySelector<HTMLButtonElement>('.search-row-cover');
            const titleBtn = row.querySelector<HTMLButtonElement>('button.truncate');
            const actionBtns = Array.from(row.querySelectorAll<HTMLButtonElement>('.search-row-action'));
            const titleStyle = titleBtn ? getComputedStyle(titleBtn) : null;
            const titleRect = titleBtn?.getBoundingClientRect();
            const firstActionRect = actionBtns[0]?.getBoundingClientRect();
            return {
                coverAriaLabel: coverBtn?.getAttribute('aria-label') ?? '',
                actionAriaLabels: actionBtns.map(btn => btn.getAttribute('aria-label') ?? ''),
                textOverflow: titleStyle?.textOverflow ?? '',
                whiteSpace: titleStyle?.whiteSpace ?? '',
                overflowX: titleStyle?.overflowX ?? '',
                isTruncated: titleBtn ? titleBtn.scrollWidth > titleBtn.clientWidth : false,
                titleHeight: titleRect?.height ?? 999,
                overlapsAction: Boolean(titleRect && firstActionRect && titleRect.right > firstActionRect.left + 1),
            };
        });

        expect(rowAudit.coverAriaLabel.trim().length).toBeGreaterThan(0);
        expect(rowAudit.actionAriaLabels.length).toBeGreaterThan(0);
        for (const ariaLabel of rowAudit.actionAriaLabels) {
            expect(ariaLabel.trim().length).toBeGreaterThan(0);
        }
        expect(rowAudit.textOverflow).toBe('ellipsis');
        expect(rowAudit.whiteSpace).toBe('nowrap');
        expect(rowAudit.overflowX).toBe('hidden');
        expect(rowAudit.isTruncated).toBe(true);
        expect(rowAudit.titleHeight).toBeLessThanOrEqual(32);
        expect(rowAudit.overlapsAction).toBe(false);

        await dispatchAndroidBack(page);
        await expect(page.getByTestId('search-workspace')).toHaveCount(0);
    });
});
