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
            i18n: { language: 'en' },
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
import { AndroidCookieLoginDialog } from '../../../src/components/android/AndroidCookieLoginDialog';
import { LocalFolderAccessPrompt } from '../../../src/components/local-folder-access/LocalFolderAccessPrompt';
import { useLocalFolderAccessStore } from '../../../src/components/local-folder-access/localFolderAccessCheck';
import LyricFilterSettingsModal from '../../../src/components/modal/LyricFilterSettingsModal';
import { UserGuideModal } from '../../../src/components/modal/UserGuideModal';
import { PageHeader } from '../../../src/components/modal/settings/kit/PageHeader';
import { Tabs } from '../../../src/components/modal/settings/kit/Tabs';
import { ThemeParkHeaderActions, ThemeParkHeaderSlot } from '../../../src/components/modal/theme-park/ThemeParkHeader';
import SceneWindow from '../../../src/components/scenes/settings/SceneWindow';
import VisPlaygroundSettingsPanel from '../../../src/components/visualizer/window/VisPlaygroundSettingsPanel';
import { SampleBox } from '../../../src/components/visualizer/window/VisPlaygroundSampleStage';
import type { VisualizerRegistryEntry } from '../../../src/components/visualizer/registry';
import type { LibraryAccountController } from '../../../src/library/core/account/account.contract';
import { omni } from '../../../src/services/onlineMusic/omni';
import { useSettingsModalStore } from '../../../src/stores/useSettingsModalStore';
import { useThemeSettingsStore } from '../../../src/stores/useThemeSettingsStore';
import type { Theme } from '../../../src/types';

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
        expect(lyricFilterSource).toContain('lg:w-[clamp(320px,46%,500px)] lg:flex-none');
        expect(lyricFilterSource).not.toContain('md:w-[500px]');
    });

    it('stacks LyricFilterSettingsModal with stacked empty-state copy on Android compact landscape and portrait, and uses elastic split on wide screens', async () => {
        const baseProps = {
            isOpen: true,
            isDaylight: false,
            currentSongTitle: 'Sample Track',
            initialRules: [],
            initialStaffPolicy: 'smart' as const,
            initialStaffMinDwellSeconds: 1.5,
            initialStaffAbsorbMode: 'off' as const,
            initialStaffPattern: '',
            loadPreviewLyrics: vi.fn().mockResolvedValue(null),
            onClose: () => {},
            onSave: () => {},
        };

        // Android compact landscape (844x390): stacked single scroll column with stacked empty-state copy.
        setAndroidRuntime(true);
        mockMatchMedia(query => query === '(max-height: 500px)');
        await act(async () => {
            root.render(React.createElement(LyricFilterSettingsModal, baseProps));
        });

        const compactLayout = document.body.querySelector<HTMLElement>('[data-lyric-filter-layout]');
        expect(compactLayout?.getAttribute('data-lyric-filter-layout')).toBe('stacked');
        expect(compactLayout?.className).toContain('overflow-y-auto');
        expect(document.body.textContent).toContain('lyricFilter.emptyTitleStacked');
        expect(document.body.textContent).not.toContain('lyricFilter.emptyTitle"');

        // Android portrait (390x844): stacked panes with stacked empty-state copy.
        mockMatchMedia(() => false);
        await act(async () => {
            root.render(React.createElement(LyricFilterSettingsModal, baseProps));
        });

        const portraitLayout = document.body.querySelector<HTMLElement>('[data-lyric-filter-layout]');
        expect(portraitLayout?.getAttribute('data-lyric-filter-layout')).toBe('stacked');
        expect(document.body.textContent).toContain('lyricFilter.emptyTitleStacked');

        // Wide desktop (>= 1024px): side-by-side split with elastic right column and left-oriented empty-state copy.
        setAndroidRuntime(false);
        mockMatchMedia(query => query === '(min-width: 1024px)');
        await act(async () => {
            root.render(React.createElement(LyricFilterSettingsModal, baseProps));
        });

        const wideLayout = document.body.querySelector<HTMLElement>('[data-lyric-filter-layout]');
        expect(wideLayout?.getAttribute('data-lyric-filter-layout')).toBe('split');
        const rulesPane = wideLayout?.children[1] as HTMLElement | undefined;
        expect(rulesPane?.className).toContain('lg:w-[clamp(320px,46%,500px)]');
        expect(document.body.textContent).toContain('lyricFilter.emptyTitle');
        expect(document.body.textContent).not.toContain('lyricFilter.emptyTitleStacked');
    });

    it('forwards left safe-area style to .st-tabs-strip and right safe-area style to .st-tabs-action when action is present', async () => {
        await act(async () => {
            root.render(React.createElement(Tabs, {
                tabs: [{ id: 'a', label: 'Tab A' }, { id: 'b', label: 'Tab B' }],
                activeId: 'a',
                onSelect: () => {},
                style: {
                    paddingLeft: 'calc(var(--folia-safe-left, 0px) + 16px)',
                    paddingRight: 'calc(var(--folia-safe-right, 0px) + 16px)',
                },
                action: React.createElement('button', { type: 'button' }, 'Default'),
            }));
        });

        const strip = host.querySelector<HTMLElement>('.st-tabs-strip');
        const actionEl = host.querySelector<HTMLElement>('.st-tabs-action');
        expect(strip?.style.paddingLeft).toContain('--folia-safe-left');
        expect(strip?.style.paddingRight).toBe('');
        expect(actionEl?.style.paddingRight).toContain('--folia-safe-right');
        expect(actionEl?.style.paddingLeft).toBe('');
    });

    it('applies Android safe-area padding to SceneWindow and VisPlaygroundSettingsPanel Tabs and Default action while keeping desktop unchanged', async () => {
        const mockTheme: Theme = {
            name: 'Test',
            backgroundColor: '#000',
            primaryColor: '#fff',
            secondaryColor: '#999',
            accentColor: '#38bdf8',
            fontStyle: 'sans',
            animationIntensity: 'normal',
        };
        const mockVisEntry = {
            mode: 'minimal',
            labelKey: 'options.visMinimal',
            beatEffects: [],
        } as unknown as VisualizerRegistryEntry;
        const visProps = {
            activeSection: 'visualizer' as const,
            onSectionChange: () => {},
            t: (key: string) => key,
            isDaylight: false,
            theme: mockTheme,
            visualizerMode: 'minimal' as const,
            visualizerEntry: mockVisEntry,
            styleDraft: { tuning: {}, change: () => {}, reset: () => {} },
            settings: {} as never,
            controlCardBg: 'transparent',
            rangeInputClass: '',
            visualizerOpacity: 1,
            previewPlaceholderId: 'default' as const,
            previewPlaceholderOptions: [{ label: 'Default', value: 'default' as const }],
            onPreviewPlaceholderChange: () => {},
            fontStyleValue: 'sans' as const,
            fontStyleOptions: [{ label: 'Sans', value: 'sans' as const }],
            subtitleFontStyleOptions: [{ label: 'Sans', value: 'sans' as const }],
            onFontStyleChange: () => {},
            customFontFamily: null,
            currentFontLabel: 'Sans',
            fontScale: 1,
            fontScaleOptions: [{ label: '100%', value: 1 }],
            onFontScaleChange: () => {},
            subtitleFontScale: 1,
            onSubtitleFontScaleChange: () => {},
            fontWeight: null,
            fontWeightOptions: [{ label: '400', value: 400 }],
            onFontWeightChange: () => {},
            onFontWeightFollowChange: () => {},
            hideTranslationSubtitle: false,
            subtitleContentMode: 'translation' as const,
            subtitleOverlayLayout: 'current' as const,
            subtitleOverlayOpacity: 1,
            subtitleOverlayBackground: false,
            subtitleUpcomingLyricsBlur: false,
            showHarmonySubtitle: false,
            harmonySubtitleBackground: false,
            subtitleFontInheritsLyrics: true,
            subtitleFontStyle: 'sans' as const,
            subtitleFontWeight: null,
        };

        // Android portrait: both left and right safe-area padding applied to Tabs strip & Default action.
        setAndroidRuntime(true);
        mockMatchMedia(() => false);
        await act(async () => {
            root.render(React.createElement(
                React.Fragment,
                null,
                React.createElement(SceneWindow, { isDaylight: false, theme: mockTheme, onClose: () => {} }),
                React.createElement('div', { 'data-testid': 'vis-panel-host' }, React.createElement(VisPlaygroundSettingsPanel, visProps)),
            ));
        });

        const stripsPortrait = host.querySelectorAll<HTMLElement>('.st-tabs-strip');
        const actionsPortrait = host.querySelectorAll<HTMLElement>('.st-tabs-action');
        expect(stripsPortrait.length).toBe(2);
        expect(actionsPortrait.length).toBe(2);
        expect(stripsPortrait[0]?.dataset.density).toBe('default');
        expect(stripsPortrait[1]?.dataset.density).toBe('compact');
        expect(actionsPortrait[1]?.className).toContain('pl-2');
        for (const strip of stripsPortrait) {
            expect(strip.style.paddingLeft).toContain('--folia-safe-left');
        }
        for (const actionEl of actionsPortrait) {
            expect(actionEl.style.paddingRight).toContain('--folia-safe-right');
            expect(actionEl.firstElementChild?.className ?? '').not.toContain('pr-3');
        }

        // Android compact landscape (844x390): right column uses 16px left and safe-right on .st-tabs-action.
        mockMatchMedia(query => query === '(min-width: 768px) and (max-height: 500px)');
        await act(async () => {
            root.render(React.createElement(
                React.Fragment,
                null,
                React.createElement(SceneWindow, { isDaylight: false, theme: mockTheme, onClose: () => {} }),
                React.createElement('div', { 'data-testid': 'vis-panel-host' }, React.createElement(VisPlaygroundSettingsPanel, visProps)),
            ));
        });

        const stripsLandscape = host.querySelectorAll<HTMLElement>('.st-tabs-strip');
        const actionsLandscape = host.querySelectorAll<HTMLElement>('.st-tabs-action');
        for (const strip of stripsLandscape) {
            expect(strip.style.paddingLeft).toBe('16px');
            expect(strip.style.paddingLeft).not.toContain('--folia-safe-left');
        }
        for (const actionEl of actionsLandscape) {
            expect(actionEl.style.paddingRight).toContain('--folia-safe-right');
        }

        // Desktop: no inline safe-area padding and original pr-3 sm:pr-4 wrapper preserved.
        setAndroidRuntime(false);
        mockMatchMedia(() => false);
        await act(async () => {
            root.render(React.createElement(
                React.Fragment,
                null,
                React.createElement(SceneWindow, { isDaylight: false, theme: mockTheme, onClose: () => {} }),
                React.createElement('div', { 'data-testid': 'vis-panel-host' }, React.createElement(VisPlaygroundSettingsPanel, visProps)),
            ));
        });

        const stripsDesktop = host.querySelectorAll<HTMLElement>('.st-tabs-strip');
        const actionsDesktop = host.querySelectorAll<HTMLElement>('.st-tabs-action');
        for (const strip of stripsDesktop) {
            expect(strip.style.paddingLeft).toBe('');
            expect(strip.style.paddingRight).toBe('');
        }
        for (const actionEl of actionsDesktop) {
            expect(actionEl.style.paddingRight).toBe('');
            expect(actionEl.firstElementChild?.className).toContain('pr-3 sm:pr-4');
        }
    });

    it('constrains AndroidCookieLoginDialog to max-h-full with compact-height safe insets, fixed shrink-0 footer, and narrow-portrait placeholder sizing', async () => {
        vi.spyOn(omni, 'getProviderLabel').mockReturnValue('SoundCloud');
        vi.spyOn(omni, 'getLoginForm').mockReturnValue({
            fields: [{ key: 'cookie', labelKey: 'cookie', placeholderKey: 'placeholder' }],
        } as unknown as ReturnType<typeof omni.getLoginForm>);
        vi.spyOn(omni, 'confirmsLoginInBrowser').mockReturnValue(true);

        const account = {
            submitFormLogin: vi.fn().mockResolvedValue({ outcome: 'signed-in' }),
        } as unknown as LibraryAccountController;

        // Short landscape (e.g. 844x390): tightens overlay inset to 8px and panel padding to p-4.
        mockMatchMedia(query => query === '(max-height: 500px)');
        await act(async () => {
            root.render(React.createElement(AndroidCookieLoginDialog, {
                isOpen: true,
                providerId: 'soundcloud',
                account,
                isDaylight: false,
                onClose: () => {},
                onTriggerWebLogin: vi.fn(),
            }));
        });

        const backdrop = document.body.querySelector<HTMLElement>('[data-testid="android-cookie-login-dialog"]');
        expect(backdrop).not.toBeNull();
        expect(backdrop?.style.paddingTop).toBe('calc(var(--folia-safe-top, 0px) + 8px)');
        expect(backdrop?.style.paddingBottom).toBe('calc(var(--folia-safe-bottom, 0px) + 8px)');
        expect(backdrop?.style.paddingLeft).toBe('calc(var(--folia-safe-left, 0px) + 8px)');
        expect(backdrop?.style.paddingRight).toBe('calc(var(--folia-safe-right, 0px) + 8px)');

        const panel = backdrop?.querySelector<HTMLElement>('[role="dialog"]');
        expect(panel?.className).toContain('max-h-full');
        expect(panel?.className).not.toContain('max-h-[calc(100dvh-2rem)]');
        expect(panel?.className).toContain('p-4');

        const scrollBody = panel?.querySelector<HTMLElement>('.overflow-y-auto');
        const footer = panel?.querySelector<HTMLElement>('[data-testid="android-cookie-login-footer"]');
        expect(scrollBody).not.toBeNull();
        expect(footer).not.toBeNull();
        expect(footer?.className).toContain('shrink-0');
        // Footer must sit outside the scrolling body so Close and Submit never scroll out of view.
        expect(scrollBody?.contains(footer ?? null)).toBe(false);

        const form = scrollBody?.querySelector<HTMLFormElement>('form');
        const submitBtn = footer?.querySelector<HTMLButtonElement>('button[type="submit"]');
        expect(form?.id).toBeTruthy();
        expect(submitBtn?.getAttribute('form')).toBe(form?.id);

        const cookieInput = form?.querySelector<HTMLInputElement>('input[type="password"]');
        expect(cookieInput?.className).toContain('placeholder:text-xs');

        // Portrait (height > 500px): restores 16px overlay inset and p-5 sm:p-6 panel padding.
        mockMatchMedia(() => false);
        await act(async () => {
            root.render(React.createElement(AndroidCookieLoginDialog, {
                isOpen: true,
                providerId: 'soundcloud',
                account,
                isDaylight: true,
                onClose: () => {},
                onTriggerWebLogin: vi.fn(),
            }));
        });
        expect(backdrop?.style.paddingTop).toBe('calc(var(--folia-safe-top, 0px) + 16px)');
        expect(panel?.className).toContain('p-5 sm:p-6');
    });

    it('applies --folia-safe-* overlay insets and h-full/w-full bounds to Android wide SettingsModal card without altering desktop', () => {
        const settingsSource = readFileSync(resolve(process.cwd(), 'src/components/modal/SettingsModal.tsx'), 'utf8');
        expect(settingsSource).toContain("paddingTop: 'calc(var(--folia-safe-top, 0px) + 12px)'");
        expect(settingsSource).toContain("paddingRight: 'calc(var(--folia-safe-right, 0px) + 16px)'");
        expect(settingsSource).toContain("paddingBottom: 'calc(var(--folia-safe-bottom, 0px) + 12px)'");
        expect(settingsSource).toContain("paddingLeft: 'calc(var(--folia-safe-left, 0px) + 16px)'");
        expect(settingsSource).toContain('grid h-full max-h-[860px] w-full max-w-[1040px]');
        expect(settingsSource).not.toContain('h-[calc(100dvh-24px)]');
        expect(settingsSource).not.toContain('w-[min(1040px,calc(100vw-32px))]');
    });

    it('wires --folia-safe-* insets, --st-* surface tokens, max-h-full scrolling, and >=44px buttons into UserGuideModal', async () => {
        useThemeSettingsStore.setState({ isDaylight: true });
        useSettingsModalStore.setState({ isUserGuideModalOpen: true });
        mockMatchMedia(query => query === '(max-height: 500px)');

        await act(async () => {
            root.render(React.createElement(UserGuideModal, { theme: null }));
        });

        const overlay = host.querySelector<HTMLElement>('[data-testid="ponder-onboarding"]');
        expect(overlay).not.toBeNull();
        expect(overlay?.getAttribute('role')).toBe('dialog');
        expect(overlay?.getAttribute('aria-modal')).toBe('true');
        expect(overlay?.getAttribute('aria-labelledby')).toBe('ponder-onboarding-title');
        expect(overlay?.style.paddingTop).toBe('calc(var(--folia-safe-top, 0px) + 8px)');
        expect(overlay?.style.paddingRight).toBe('calc(var(--folia-safe-right, 0px) + 8px)');
        expect(overlay?.style.paddingBottom).toBe('calc(var(--folia-safe-bottom, 0px) + 8px)');
        expect(overlay?.style.paddingLeft).toBe('calc(var(--folia-safe-left, 0px) + 8px)');

        const panel = overlay?.firstElementChild as HTMLElement | null;
        expect(panel?.className).toContain('max-h-full');
        expect(panel?.className).toContain('overflow-y-auto');
        expect(panel?.className).toContain('bg-[var(--st-win)]');
        expect(panel?.className).toContain('border-[var(--st-line)]');
        expect(panel?.className).not.toContain('bg-white');
        expect(panel?.className).not.toContain('bg-[#18181b]');
        expect(panel?.className).not.toContain('border-zinc-');
        expect(panel?.style.getPropertyValue('--st-win')).toBe('#f3f3f4');
        expect(panel?.style.getPropertyValue('--st-line')).toBeTruthy();

        const openBtn = host.querySelector<HTMLButtonElement>('[data-testid="ponder-onboarding-open-button"]');
        const closeBtn = host.querySelector<HTMLButtonElement>('[data-testid="ponder-onboarding-close-button"]');
        expect(openBtn?.className).toContain('min-h-11');
        expect(closeBtn?.className).toContain('min-h-11');

        await act(async () => {
            useSettingsModalStore.setState({ isUserGuideModalOpen: false });
        });
    });

    it('wires --folia-safe-* insets, fixed shrink-0 footer, --st-* surface tokens, and >=44px buttons into LocalFolderAccessPrompt', async () => {
        useThemeSettingsStore.setState({ isDaylight: false });
        useLocalFolderAccessStore.setState({
            isOpen: true,
            rows: [
                { rootFolderName: 'Albums', songCount: 12, result: null },
                { rootFolderName: 'Singles', songCount: 5, result: 'restored' },
            ],
        });
        mockMatchMedia(query => query === '(max-height: 500px)');

        await act(async () => {
            root.render(React.createElement(LocalFolderAccessPrompt, { theme: null }));
        });

        const panel = host.querySelector<HTMLElement>('[data-testid="local-folder-access-prompt"]');
        expect(panel).not.toBeNull();
        expect(panel?.getAttribute('role')).toBe('dialog');
        expect(panel?.getAttribute('aria-modal')).toBe('true');
        expect(panel?.getAttribute('aria-labelledby')).toBe('local-folder-access-title');

        const overlay = panel?.parentElement as HTMLElement | null;
        expect(overlay?.style.paddingTop).toBe('calc(var(--folia-safe-top, 0px) + 8px)');
        expect(overlay?.style.paddingRight).toBe('calc(var(--folia-safe-right, 0px) + 8px)');
        expect(overlay?.style.paddingBottom).toBe('calc(var(--folia-safe-bottom, 0px) + 8px)');
        expect(overlay?.style.paddingLeft).toBe('calc(var(--folia-safe-left, 0px) + 8px)');

        expect(panel?.className).toContain('max-h-full');
        expect(panel?.className).not.toContain('max-h-[85vh]');
        expect(panel?.className).toContain('bg-[var(--st-win)]');
        expect(panel?.className).toContain('border-[var(--st-line)]');
        expect(panel?.className).not.toContain('bg-white');
        expect(panel?.className).not.toContain('bg-[#18181b]');
        expect(panel?.className).not.toContain('border-zinc-');
        expect(panel?.style.getPropertyValue('--st-win')).toBe('#1a1a1d');
        expect(panel?.style.getPropertyValue('--st-line')).toBeTruthy();

        const scrollBody = panel?.querySelector<HTMLElement>('.overflow-y-auto');
        const closeBtn = host.querySelector<HTMLButtonElement>('[data-testid="local-folder-access-close"]');
        expect(scrollBody).not.toBeNull();
        expect(closeBtn).not.toBeNull();
        expect(scrollBody?.contains(closeBtn ?? null)).toBe(false);
        expect(closeBtn?.closest('.shrink-0')).not.toBeNull();
        expect(closeBtn?.className).toContain('min-h-11');

        const folderRow = host.querySelector<HTMLLIElement>('[data-folder="Albums"]');
        const pickBtn = folderRow?.querySelector<HTMLButtonElement>('button');
        expect(pickBtn?.className).toContain('min-h-11');

        await act(async () => {
            useLocalFolderAccessStore.setState({ isOpen: false, rows: [] });
        });
    });

    it('widens SampleBox on Android portrait only when portraitWide is enabled, preserving ThemeParkPreview default ratio', async () => {
        const origWidth = window.innerWidth;
        const origHeight = window.innerHeight;
        Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
        Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true });
        setAndroidRuntime(true);

        try {
            await act(async () => {
                root.render(React.createElement(
                    React.Fragment,
                    null,
                    React.createElement(
                        SampleBox,
                        {
                            room: 'min-h-[160px] flex-1',
                            className: 'sample-default',
                            children: React.createElement('div', null, 'ThemePark'),
                        },
                    ),
                    React.createElement(
                        SampleBox,
                        {
                            room: 'min-h-[160px] flex-1',
                            portraitWide: true,
                            className: 'sample-wide',
                            children: React.createElement('div', null, 'VisPlayground'),
                        },
                    ),
                ));
            });

            const defaultBox = host.querySelector<HTMLElement>('.sample-default');
            const wideBox = host.querySelector<HTMLElement>('.sample-wide');
            expect(defaultBox?.dataset.portraitWide).toBeUndefined();
            expect(defaultBox?.style.aspectRatio).toBe('1.45');
            expect(defaultBox?.parentElement?.className).not.toContain('min-h-[220px]');

            expect(wideBox?.dataset.portraitWide).toBe('true');
            expect(wideBox?.style.aspectRatio).toBe('1.75');
            expect(wideBox?.parentElement?.className).toContain('min-h-[220px]');

            // Landscape viewport leaves both using raw aspect ratio with no portrait-wide override.
            Object.defineProperty(window, 'innerWidth', { value: 844, configurable: true });
            Object.defineProperty(window, 'innerHeight', { value: 390, configurable: true });
            await act(async () => {
                window.dispatchEvent(new Event('resize'));
            });
            expect(wideBox?.dataset.portraitWide).toBeUndefined();
            expect(wideBox?.parentElement?.className).not.toContain('min-h-[220px]');
        } finally {
            Object.defineProperty(window, 'innerWidth', { value: origWidth, configurable: true });
            Object.defineProperty(window, 'innerHeight', { value: origHeight, configurable: true });
        }
    });
});
