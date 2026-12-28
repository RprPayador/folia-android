// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/android/androidSafeAreaAndNarrowLayout.test.ts
// Verifies horizontal safe-area avoidance contracts for fullscreen Android modals (StudioWindow,
// PageHeader, SettingsModal, ThemeParkColumn), compact ThemeParkHeader behavior, and narrow
// anti-clipping layouts (PlatformColumn, search.css, LyricFilterSettingsModal).

import type * as ReactI18next from 'react-i18next';
import type * as FramerMotion from 'framer-motion';

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<typeof ReactI18next>();
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
        }),
    };
});

vi.mock('framer-motion', async (importOriginal) => {
    const actual = await importOriginal<typeof FramerMotion>();
    const makeMock = (tag: 'div' | 'span') => React.forwardRef<HTMLElement, React.HTMLAttributes<HTMLElement>>(
        function MockMotion(props, ref) {
            const { children, ...rest } = props;
            const domProps: React.HTMLAttributes<HTMLElement> & Record<string, unknown> = {};
            for (const [key, value] of Object.entries(rest)) {
                if (
                    key === 'initial'
                    || key === 'animate'
                    || key === 'exit'
                    || key === 'transition'
                    || key === 'layoutId'
                    || key === 'layoutDependency'
                    || key === 'layoutScroll'
                ) {
                    continue;
                }
                domProps[key] = value;
            }
            return React.createElement(tag, { ...domProps, ref }, children);
        },
    );
    return {
        ...actual,
        useIsPresent: () => true,
        AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        motion: {
            ...actual.motion,
            div: makeMock('div'),
            span: makeMock('span'),
        },
    };
});

import StudioWindow, { StudioColumnBody } from '../../../src/components/shared/StudioWindow';
import { PageHeader } from '../../../src/components/modal/settings/kit/PageHeader';
import { ThemeParkHeaderActions, ThemeParkHeaderSlot } from '../../../src/components/modal/theme-park/ThemeParkHeader';

const setAndroidRuntime = (enabled: boolean) => {
    const win = window as Window & {
        Capacitor?: { isNativePlatform: () => boolean; getPlatform: () => string };
    };
    if (enabled) {
        win.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
        document.documentElement.setAttribute('data-android-app', 'true');
    } else {
        Reflect.deleteProperty(win, 'Capacitor');
        document.documentElement.removeAttribute('data-android-app');
    }
};

const mockMatchMedia = (matcher: (query: string) => boolean) => {
    Object.defineProperty(window, 'matchMedia', {
        writable: true,
        configurable: true,
        value: vi.fn((query: string) => ({
            matches: matcher(query),
            media: query,
            onchange: null,
            addListener: vi.fn(),
            removeListener: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            dispatchEvent: vi.fn(),
        })),
    });
};

describe('Android fullscreen modal safe-area and narrow layout contracts', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeAll(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        if (typeof ResizeObserver === 'undefined') {
            class StubResizeObserver {
                observe() {}
                unobserve() {}
                disconnect() {}
            }
            (globalThis as unknown as { ResizeObserver: typeof StubResizeObserver }).ResizeObserver = StubResizeObserver;
        }
    });

    beforeEach(() => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        setAndroidRuntime(false);
        mockMatchMedia(() => false);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        host.remove();
        setAndroidRuntime(false);
        vi.restoreAllMocks();
    });

    it('applies horizontal safe-area padding to StudioWindow stage and StudioColumnBody on Android portrait and splits left/right on compact landscape', async () => {
        setAndroidRuntime(true);
        mockMatchMedia(() => false);

        await act(async () => {
            root.render(React.createElement(StudioWindow, {
                title: 'Theme Park',
                onBack: () => {},
                backLabel: 'Back',
                isDaylight: false,
                stage: React.createElement('div', { 'data-testid': 'stage-content' }, 'Stage'),
                children: React.createElement(StudioColumnBody, null, React.createElement('div', null, 'Column')),
            }));
        });

        const section = host.querySelector('section');
        const columnBody = host.querySelector<HTMLElement>('aside > div');
        expect(section?.style.paddingLeft).toContain('--folia-safe-left');
        expect(section?.style.paddingRight).toContain('--folia-safe-right');
        expect(columnBody?.style.paddingLeft).toContain('--folia-safe-left');
        expect(columnBody?.style.paddingRight).toContain('--folia-safe-right');

        // Compact landscape (e.g. 844x390): left stage gets safe-left, right column gets safe-right.
        mockMatchMedia(query => query === '(min-width: 768px) and (max-height: 500px)');
        await act(async () => {
            root.render(React.createElement(StudioWindow, {
                title: 'Theme Park',
                onBack: () => {},
                backLabel: 'Back',
                isDaylight: false,
                stage: React.createElement('div', { 'data-testid': 'stage-content' }, 'Stage'),
                children: React.createElement(StudioColumnBody, null, React.createElement('div', null, 'Column')),
            }));
        });

        expect(section?.style.paddingLeft).toContain('--folia-safe-left');
        expect(section?.style.paddingRight).not.toContain('--folia-safe-right');
        expect(columnBody?.style.paddingLeft).not.toContain('--folia-safe-left');
        expect(columnBody?.style.paddingRight).toContain('--folia-safe-right');
    });

    it('omits Android safe-area inline padding on desktop StudioWindow and PageHeader', async () => {
        setAndroidRuntime(false);
        await act(async () => {
            root.render(React.createElement(
                React.Fragment,
                null,
                React.createElement(StudioWindow, {
                    title: 'Theme Park',
                    onBack: () => {},
                    backLabel: 'Back',
                    isDaylight: false,
                    stage: React.createElement('div', null, 'Stage'),
                    children: React.createElement(StudioColumnBody, null, React.createElement('div', null, 'Column')),
                }),
                React.createElement(PageHeader, {
                    title: 'Appearance',
                    contents: [{ id: 'theme', label: 'Theme' }, { id: 'lyrics', label: 'Lyrics' }],
                    activeId: 'theme',
                    onSelect: () => {},
                    closeLabel: 'Close',
                    onClose: () => {},
                    safeHorizontal: false,
                }),
            ));
        });

        const section = host.querySelector('section');
        expect(section?.style.paddingLeft).toBe('');
        expect(section?.style.paddingRight).toBe('');
        const pageHeader = host.querySelectorAll('header')[1];
        const titleRow = pageHeader?.firstElementChild as HTMLElement | null;
        expect(titleRow?.style.paddingLeft).toBe('');
        expect(titleRow?.style.paddingRight).toBe('');
    });

    it('applies horizontal safe-area padding to PageHeader title, summary, and anchor tabs when safeHorizontal is enabled', async () => {
        setAndroidRuntime(true);
        await act(async () => {
            root.render(React.createElement(PageHeader, {
                title: 'Appearance',
                contents: [{ id: 'theme', label: 'Theme' }, { id: 'lyrics', label: 'Lyrics' }],
                activeId: 'theme',
                onSelect: () => {},
                closeLabel: 'Close',
                onClose: () => {},
                showClose: false,
                safeHorizontal: true,
            }));
        });

        const header = host.querySelector('header');
        const titleRow = header?.firstElementChild as HTMLElement | null;
        const tabStrip = header?.querySelector<HTMLElement>('.st-tabs-strip');
        expect(titleRow?.style.paddingLeft).toContain('--folia-safe-left');
        expect(titleRow?.style.paddingRight).toContain('--folia-safe-right');
        expect(tabStrip?.style.paddingLeft).toContain('--folia-safe-left');
        expect(tabStrip?.style.paddingRight).toContain('--folia-safe-right');
    });

    it('hides targetHint and uses compact non-shrinking labels in ThemeParkHeader on Android compact viewports', async () => {
        setAndroidRuntime(true);
        mockMatchMedia(query => query.includes('max-width: 767px'));

        await act(async () => {
            root.render(React.createElement(
                'div',
                null,
                React.createElement(ThemeParkHeaderSlot, {
                    target: 'custom',
                    targetHint: 'Editing your saved custom theme.',
                    onTargetChange: () => {},
                }),
                React.createElement(ThemeParkHeaderActions, {
                    target: 'custom',
                    canSave: true,
                    onReset: () => {},
                    onSave: () => {},
                }),
            ));
        });

        expect(host.textContent).not.toContain('Editing your saved custom theme.');
        expect(host.textContent).toContain('ui.reset');
        expect(host.textContent).toContain('options.save');
        const actionButtons = Array.from(host.querySelectorAll('button')).slice(-2);
        for (const btn of actionButtons) {
            expect(btn.className).toContain('shrink-0');
        }
    });

    it('tightens narrow .search-kinds typography while preserving 44px touch height and stacks LyricFilterSettingsModal title row below lg', () => {
        const searchCss = readFileSync(resolve(process.cwd(), 'src/components/app/search/search.css'), 'utf8');
        expect(searchCss).toMatch(/@media\s*\(max-width:\s*640px\)\s*\{[\s\S]*?\.search-kinds\s*\{[^}]*gap:\s*8px;[\s\S]*?--search-kind-size:\s*14px;/s);
        expect(searchCss).toMatch(/\.search-kind\s*\{[^}]*min-height:\s*44px;/s);

        const lyricFilterSource = readFileSync(resolve(process.cwd(), 'src/components/modal/LyricFilterSettingsModal.tsx'), 'utf8');
        expect(lyricFilterSource).toContain('flex-col gap-0.5 px-4 pb-1.5 pt-2.5 text-[13px] text-[color:var(--st-t2)] sm:px-6 lg:flex-row lg:items-baseline lg:justify-between lg:gap-4');
    });
});
