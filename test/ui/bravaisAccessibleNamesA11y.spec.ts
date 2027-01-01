import { expect, test, type Page } from '@playwright/test';
import { installBaseState, mockNeteaseApi, openApp } from './helpers/appFixtures';

// test/ui/bravaisAccessibleNamesA11y.spec.ts
// Bravais 书库无障碍命名回归测试（WCAG 2.2 SC 2.5.3 Label in Name 与 SC 4.1.2 Name, Role, Value）：
// 在 1280x800 的 Dark 与 Daylight 主题下验证 Bravais 磁贴（含角标）与 HomeSeamShortcuts 直达按钮的可见文本与可访问名称一致。

type TileNameAudit = {
    slot: string;
    role: string | null;
    visibleBadge: string;
    visibleTitle: string;
    visibleText: string;
    accessibleName: string;
};

type ShortcutNameAudit = {
    action: string;
    visibleLabel: string;
    labelAriaHidden: string | null;
    accessibleName: string;
    title: string | null;
};

const bootBravais = async (page: Page, theme: 'dark' | 'daylight') => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await installBaseState(page, { neteaseMode: 'logged-in' });
    await page.addInitScript((selectedTheme: 'dark' | 'daylight') => {
        localStorage.setItem('library_suite', 'bravais');
        localStorage.setItem('folia_app_language', 'en');
        localStorage.setItem('daylight_mode', selectedTheme === 'daylight' ? 'true' : 'false');
    }, theme);
    await mockNeteaseApi(page, 'logged-in');
    await openApp(page);
    await expect(page.locator('[data-library-stage="bravais"]')).toBeVisible({ timeout: 20_000 });
};

const auditBravaisTiles = (page: Page): Promise<TileNameAudit[]> => page.evaluate(() => {
    const normalize = (value: string) => value.trim().replace(/\s+/g, ' ');
    const isElementVisible = (node: Element | null): node is HTMLElement => {
        if (!(node instanceof HTMLElement)) return false;
        const style = getComputedStyle(node);
        return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
    };
    const resolveName = (el: HTMLElement): string => {
        const labelledBy = (el.getAttribute('aria-labelledby') ?? '').trim();
        if (labelledBy) {
            return normalize(
                labelledBy
                    .split(/\s+/)
                    .map(id => {
                        const target = document.getElementById(id);
                        if (!target) return '';
                        const ariaLabel = target.getAttribute('aria-label');
                        return ariaLabel ?? target.textContent ?? '';
                    })
                    .join(' '),
            );
        }
        const ariaLabel = el.getAttribute('aria-label');
        if (ariaLabel) return normalize(ariaLabel);
        return normalize(el.textContent ?? '');
    };

    const tiles = Array.from(document.querySelectorAll<HTMLElement>('[data-library-stage="bravais"] .bravais-tile'));
    const results: TileNameAudit[] = [];
    for (const tile of tiles) {
        const article = tile.querySelector<HTMLElement>('article[role="button"]');
        if (!article) continue;
        const badgeNode = article.querySelector('.lattice-poster-badge');
        const titleNode = article.querySelector('.lattice-poster-copy strong');
        const subtitleNode = article.querySelector('.lattice-poster-copy small');
        const visibleBadge = isElementVisible(badgeNode) ? normalize(badgeNode.textContent ?? '') : '';
        const visibleTitle = isElementVisible(titleNode) ? normalize(titleNode.textContent ?? '') : '';
        const visibleSubtitle = isElementVisible(subtitleNode) ? normalize(subtitleNode.textContent ?? '') : '';
        const visibleText = normalize([visibleBadge, visibleTitle, visibleSubtitle].filter(Boolean).join(' '));
        results.push({
            slot: tile.getAttribute('data-bravais-slot') ?? '',
            role: article.getAttribute('role'),
            visibleBadge,
            visibleTitle,
            visibleText,
            accessibleName: resolveName(article),
        });
    }
    return results;
});

const auditHomeShortcuts = (page: Page): Promise<ShortcutNameAudit[]> => page.evaluate(() => {
    const normalize = (value: string) => value.trim().replace(/\s+/g, ' ');
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-bravais-shortcuts] button.bravais-seam-shortcut'));
    return buttons.map(button => {
        const label = button.querySelector<HTMLElement>('.is-label');
        return {
            action: button.getAttribute('data-bravais-seam-action') ?? '',
            visibleLabel: normalize(label?.textContent ?? ''),
            labelAriaHidden: label?.getAttribute('aria-hidden') ?? null,
            accessibleName: normalize(button.getAttribute('aria-label') ?? button.textContent ?? ''),
            title: button.getAttribute('title'),
        };
    });
});

const assertNoDuplicateIds = async (page: Page) => {
    const duplicates = await page.evaluate(() => {
        const counts = new Map<string, number>();
        for (const el of document.querySelectorAll('[id]')) {
            const id = el.getAttribute('id');
            if (!id) continue;
            counts.set(id, (counts.get(id) ?? 0) + 1);
        }
        return Array.from(counts.entries())
            .filter(([, count]) => count > 1)
            .map(([id]) => id);
    });
    expect(duplicates).toEqual([]);
};

const assertTilesLabelInName = (tiles: readonly TileNameAudit[]) => {
    const badgedTiles = tiles.filter(tile => tile.visibleBadge.length > 0 && tile.visibleTitle.length > 0);
    expect(badgedTiles.length).toBeGreaterThan(0);
    for (const tile of badgedTiles) {
        const normalizedName = tile.accessibleName.toLowerCase();
        expect(normalizedName, `tile ${tile.slot} missing visible badge "${tile.visibleBadge}"`).toContain(tile.visibleBadge.toLowerCase());
        const titlePrefix = tile.visibleTitle.replace(/[….]$/, '').trim().toLowerCase();
        if (titlePrefix) {
            expect(normalizedName, `tile ${tile.slot} missing visible title "${titlePrefix}"`).toContain(titlePrefix);
        }
    }
};

test.describe('Bravais accessible names (WCAG 2.2 SC 2.5.3 & 4.1.2)', () => {
    for (const theme of ['dark', 'daylight'] as const) {
        test(`tiles and seam shortcuts keep visible label in accessible name (${theme} theme)`, async ({ page }) => {
            await bootBravais(page, theme);

            const badgedTileLocator = page.locator('[data-library-stage="bravais"] article[role="button"] .lattice-poster-badge').first();
            await expect(badgedTileLocator).toBeVisible({ timeout: 15_000 });

            const homeTiles = await auditBravaisTiles(page);
            assertTilesLabelInName(homeTiles);

            const shortcuts = await auditHomeShortcuts(page);
            for (const shortcut of shortcuts) {
                expect(shortcut.labelAriaHidden, `shortcut ${shortcut.action} must not hide visible label`).toBeNull();
                expect(shortcut.visibleLabel.length, `shortcut ${shortcut.action} visible label`).toBeGreaterThan(0);
                expect(
                    shortcut.accessibleName.toLowerCase().startsWith(shortcut.visibleLabel.toLowerCase()),
                    `shortcut ${shortcut.action}: "${shortcut.accessibleName}" should start with "${shortcut.visibleLabel}"`,
                ).toBe(true);
                expect(shortcut.title, `shortcut ${shortcut.action} title`).toBeTruthy();
            }

            await assertNoDuplicateIds(page);

            // Enter a collection (e.g. Liked Songs via shortcut or an in-viewport playlist tile) and verify track tiles too.
            const likedShortcut = page.locator('[data-bravais-shortcuts] button[data-bravais-shortcut="liked"]').first();
            if (await likedShortcut.isVisible()) {
                await likedShortcut.click();
            } else {
                const inViewportSlot = await page.evaluate(() => {
                    const tiles = Array.from(document.querySelectorAll<HTMLElement>('[data-library-stage="bravais"] .bravais-tile'));
                    for (const tile of tiles) {
                        const article = tile.querySelector<HTMLElement>('article[role="button"]');
                        if (!article) continue;
                        const rect = article.getBoundingClientRect();
                        if (rect.width > 40 && rect.height > 40 && rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight) {
                            return tile.getAttribute('data-bravais-slot');
                        }
                    }
                    return null;
                });
                expect(inViewportSlot, 'expected at least one interactive Bravais tile inside viewport').toBeTruthy();
                await page.locator(`[data-library-stage="bravais"] .bravais-tile[data-bravais-slot="${inViewportSlot}"] article[role="button"]`).click();
            }

            await expect(page.locator('[data-library-stage="bravais"] [data-bravais-seam-title]').first()).toBeVisible({ timeout: 15_000 });
            const collectionTiles = await auditBravaisTiles(page);
            if (collectionTiles.length > 0) {
                assertTilesLabelInName(collectionTiles);
            }
            await assertNoDuplicateIds(page);
        });
    }
});
