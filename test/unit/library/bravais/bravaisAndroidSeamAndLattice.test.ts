// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAndroidShortLandscapeSeam } from '@/library/suites/bravais/BravaisSeamHome';
import BravaisSeamHomeTools from '@/library/suites/bravais/BravaisSeamHomeTools';
import BravaisSeamSearch from '@/library/suites/bravais/BravaisSeamSearch';
import { closeBravaisHomePopover } from '@/library/suites/bravais/bravaisHomeUiStore';
import type { BravaisHomeSeam, BravaisHomeTool, BravaisHomeToolId } from '@/library/suites/bravais/bravaisHomeModels';
import type { BravaisLayer } from '@/library/suites/bravais/bravaisLayer';
import { resolveLatticeBackLabel } from '@/components/app/lattice/Lattice';
import WallBackButton from '@/components/wall/WallBackButton';
import zhCN from '@/i18n/locales/zh-CN';
import en from '@/i18n/locales/en';
import viLocale from '@/i18n/locales/vi';
import idLocale from '@/i18n/locales/in';

// test/unit/library/bravais/bravaisAndroidSeamAndLattice.test.ts
// 验证 Android 手机横屏紧凑缝栏判定、工具格精简与更多菜单收纳，以及 Lattice 返回按钮桌面端/触控端文案与四个语言包。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const makeTool = (id: BravaisHomeToolId): BravaisHomeTool => ({
    id,
    label: id,
    run: vi.fn(),
});

afterEach(() => {
    closeBravaisHomePopover('menu');
    document.body.innerHTML = '';
});

describe('isAndroidShortLandscapeSeam', () => {
    it('enables compact landscape seam only on Android phone-landscape or short height viewports', () => {
        expect(isAndroidShortLandscapeSeam(true, { profile: 'phone-landscape', height: 390 })).toBe(true);
        expect(isAndroidShortLandscapeSeam(true, { profile: 'phone-landscape', height: 520 })).toBe(true);
        expect(isAndroidShortLandscapeSeam(true, { profile: 'tablet-landscape', height: 480 })).toBe(true);
        expect(isAndroidShortLandscapeSeam(true, { profile: 'phone-portrait', height: 844 })).toBe(false);
        expect(isAndroidShortLandscapeSeam(true, { profile: 'tablet-portrait', height: 1480 })).toBe(false);
        expect(isAndroidShortLandscapeSeam(false, { profile: 'phone-landscape', height: 390 })).toBe(false);
        expect(isAndroidShortLandscapeSeam(false, { profile: 'tablet-landscape', height: 420 })).toBe(false);
    });
});

describe('BravaisSeamHomeTools compactDock rendering', () => {
    it('renders only search and more in the dock and exposes settings, queue, and page tools in the more menu', () => {
        const home: BravaisHomeSeam = {
            tools: (['search', 'directory', 'manage-hidden', 'queue', 'player', 'settings'] as BravaisHomeToolId[]).map(makeTool),
            menuLabel: 'More',
            pageToolsLabel: 'Page',
            search: {
                title: 'Search',
                placeholder: 'Search',
                hint: 'Search online',
                submitLabel: 'Go',
                closeLabel: 'Close',
                onSubmit: vi.fn(),
            },
        };
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);

        act(() => {
            root.render(React.createElement(BravaisSeamHomeTools, {
                home,
                compact: false,
                compactDock: true,
                onExpand: vi.fn(),
            }));
        });

        const dockButtons = Array.from(container.querySelectorAll('.bravais-seam-tools button'))
            .map(button => button.getAttribute('data-bravais-seam-action'));
        expect(dockButtons).toEqual(['search', 'more']);
        expect(container.querySelector('[data-bravais-page-tools]')).toBeNull();

        const moreButton = container.querySelector<HTMLButtonElement>('[data-bravais-seam-action="more"]');
        expect(moreButton).not.toBeNull();
        act(() => {
            moreButton?.click();
        });

        const menuButtons = Array.from(container.querySelectorAll('[data-bravais-seam-menu] button'))
            .map(button => button.getAttribute('data-bravais-seam-action'));
        expect(menuButtons).toEqual(['directory', 'manage-hidden', 'settings', 'queue', 'player']);

        act(() => {
            root.unmount();
        });
    });
});

describe('Lattice back button label resolution & locales', () => {
    it('interpolates platform modifier on desktop and uses touch copy on Android', () => {
        const interpolate = (localeHome: { latticeBack: string; latticeBackTouch: string }) => (
            (key: string, options?: Record<string, unknown>) => {
                const template = key === 'home.latticeBackTouch' ? localeHome.latticeBackTouch : localeHome.latticeBack;
                const mod = typeof options?.mod === 'string' ? options.mod : '';
                return mod ? template.replace('{{mod}}', mod) : template;
            }
        );

        const zhT = interpolate(zhCN.home);
        const enT = interpolate(en.home);

        const desktopMac = resolveLatticeBackLabel(zhT, false, 'Cmd');
        expect(desktopMac).toContain('Cmd + B');
        expect(desktopMac).not.toContain('{{mod}}');

        const desktopWin = resolveLatticeBackLabel(enT, false, 'Ctrl');
        expect(desktopWin).toContain('Ctrl + B');
        expect(desktopWin).not.toContain('{{mod}}');

        const androidZh = resolveLatticeBackLabel(zhT, true, 'Ctrl');
        expect(androidZh).toBe(zhCN.home.latticeBackTouch);
        expect(androidZh).not.toContain('{{mod}}');
        expect(androidZh).not.toContain('Ctrl');

        const androidEn = resolveLatticeBackLabel(enT, true, 'Cmd');
        expect(androidEn).toBe(en.home.latticeBackTouch);
        expect(androidEn).not.toContain('{{mod}}');
    });

    it('provides non-empty home.latticeBackTouch without keyboard placeholders across all four locales', () => {
        const locales = [zhCN, en, viLocale, idLocale];
        for (const locale of locales) {
            expect(locale.home.latticeBackTouch).toBeTruthy();
            expect(locale.home.latticeBackTouch).not.toContain('{{mod}}');
            expect(locale.home.latticeBack).toContain('{{mod}}');
        }
    });

    it('keeps aria-label and title consistent on WallBackButton', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);

        act(() => {
            root.render(React.createElement(WallBackButton, {
                label: zhCN.home.latticeBackTouch,
                onBack: vi.fn(),
            }));
        });

        const button = container.querySelector<HTMLButtonElement>('.lattice-back');
        expect(button).not.toBeNull();
        expect(button?.getAttribute('aria-label')).toBe('返回上一页');
        expect(button?.getAttribute('title')).toBe('返回上一页');

        act(() => {
            root.unmount();
        });
    });
});

// 主人已定稿 A 轻透圆角底块，禁止改回贴边白杠
describe('Android Bravais seam active highlight contract (3A)', () => {
    it('locks 3A translucent rounded highlight block for dark and daylight modes and bans flush-left 3px white bar', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
        const seamStart = css.indexOf("html[data-android-app='true'] .bravais-seam-home .bravais-seam-tabs .bravais-seam-home-tab {");
        const seamEnd = css.indexOf('/* 手机端横条来源图标按钮', seamStart);
        expect(seamStart).toBeGreaterThan(-1);
        expect(seamEnd).toBeGreaterThan(seamStart);

        const seamSection = css.slice(seamStart, seamEnd);

        // 正向断言：一级页签与二级分类圆角 10px、≥44px 热区、暗色与日间轻透半透明底块
        const tabBlock = seamSection.match(/\.bravais-seam-tabs\s+\.bravais-seam-home-tab\s*\{[^}]*\}/)?.[0] ?? '';
        const sectionBlock = seamSection.match(/\.bravais-seam-home\s+\.bravais-seam-section\s*\{[^}]*\}/)?.[0] ?? '';
        const tabActiveBlock = seamSection.match(/\.bravais-seam-tabs\s+\.bravais-seam-home-tab\.is-active\s*\{[^}]*\}/)?.[0] ?? '';
        const sectionActiveBlock = seamSection.match(/\.bravais-seam-home\s+\.bravais-seam-section\.is-active\s*\{[^}]*\}/)?.[0] ?? '';
        const daylightActiveBlock = seamSection.match(/\.bravais-root\.is-daylight[\s\S]*?\.bravais-seam-section\.is-active\s*\{[^}]*\}/)?.[0] ?? '';

        expect(tabBlock).toContain('border-radius: 10px;');
        expect(tabBlock).toContain('min-width: 44px;');
        expect(tabBlock).toContain('min-height: 44px;');

        expect(sectionBlock).toContain('border-radius: 10px;');
        expect(sectionBlock).toContain('min-width: 44px;');
        expect(sectionBlock).toContain('min-height: 44px;');

        expect(tabActiveBlock).toContain('background: rgba(255, 255, 255, 0.11);');
        expect(sectionActiveBlock).toContain('background: rgba(255, 255, 255, 0.11);');
        expect(daylightActiveBlock).toContain('background: rgba(28, 25, 23, 0.10);');

        // 显式禁用 ::before 伪元素与动画，并保护触屏 :hover 重置不覆盖 .is-active
        expect(seamSection).toMatch(/\.bravais-seam-home-tab::before[\s\S]*?content:\s*none;[\s\S]*?display:\s*none;/);
        expect(seamSection).toMatch(/\.bravais-seam-section\.is-active::before\s*\{[^}]*content:\s*none;[^}]*display:\s*none;/);
        expect(seamSection).toContain(':hover:not(:disabled):not(.is-active)');
        expect(seamSection).toContain('button.bravais-seam-section:hover:not(.is-active)');

        // 反向断言：禁止改回左缘 3px 贴边白杠
        expect(seamSection).not.toContain('border-radius: 0 999px 999px 0');
        expect(seamSection).not.toContain('width: 3px');
    });
});

describe('Bravais daylight focus halo, search form focus ring, adaptive menu width, and Android 44px touch rules', () => {
    it('wires .focus-ring-within on BravaisSeamSearch form while keeping existing search attributes', () => {
        const layer = {
            key: 'home',
            surface: 'home',
            seam: {
                title: 'Library',
                crumb: 'Library',
                home: {
                    tools: [],
                    menuLabel: 'More',
                    pageToolsLabel: 'Page',
                    search: {
                        title: 'Search',
                        placeholder: 'Search online',
                        hint: 'Press Enter to search',
                        submitLabel: 'Search',
                        closeLabel: 'Close search',
                        onSubmit: vi.fn(),
                    },
                },
            },
        } as unknown as BravaisLayer;

        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);

        act(() => {
            root.render(React.createElement(BravaisSeamSearch, { layer }));
        });

        const form = container.querySelector<HTMLFormElement>('form.bravais-search-form');
        expect(form).not.toBeNull();
        expect(form?.className).toContain('focus-ring-within');
        expect(form?.getAttribute('role')).toBe('search');

        act(() => {
            root.unmount();
        });
    });

    it('fixes daylight --focus-ring-halo fallback, clears search input focus-visible shadow, adapts more menu width, and enforces Android 44px targets', () => {
        const indexCss = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
        expect(indexCss).toMatch(/\.is-daylight\s*\{[^}]*--focus-ring-halo:\s*var\(--bg-color,\s*#fafaf9\);/s);

        const bravaisCss = readFileSync(resolve(process.cwd(), 'src/library/suites/bravais/bravais.css'), 'utf8');
        expect(bravaisCss).toMatch(/\.bravais-root\.is-daylight\s*\{[^}]*--focus-ring-halo:\s*var\(--bravais-seam-paper,\s*#f4f2ee\);/s);

        const homeCss = readFileSync(resolve(process.cwd(), 'src/library/suites/bravais/bravaisHome.css'), 'utf8');
        expect(homeCss).toMatch(/\.bravais-search-form\s+input:focus-visible\s*\{[^}]*box-shadow:\s*none;/s);
        expect(homeCss).toMatch(/\.bravais-seam-menu\.is-home\s*\{[^}]*right:\s*auto;[^}]*left:\s*-6px;[^}]*width:\s*max-content;[^}]*min-width:\s*max\(100%,\s*168px\);[^}]*max-width:\s*min\(260px,\s*calc\(100vw\s*-\s*24px\)\);/s);
        expect(homeCss).toMatch(/\.bravais-seam\s+\.bravais-seam-menu\.is-home\s+button\s*\{[^}]*white-space:\s*nowrap;/s);

        const androidCss = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
        expect(androidCss).toContain("html[data-android-app='true'] .bravais-seam-search button.bravais-seam-crumb");
        expect(androidCss).toContain("html[data-android-app='true'] .bravais-seam-search .bravais-seam-level");
        expect(androidCss).toContain("html[data-android-app='true'] .bravais-seam-search .bravais-search-form .bravais-seam-icon");
        expect(androidCss).toContain("html[data-android-app='true'] .bravais-seam .bravais-seam-menu.is-home button");
    });
});
