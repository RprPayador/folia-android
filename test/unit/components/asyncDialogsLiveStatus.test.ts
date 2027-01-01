// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Theme } from '@/types';
import type { ModManagerClasses } from '@/mods/manager/modManagerClasses';
import type { ModMarketProgress } from '@/mods/types';
import type { ModViewItem } from '@/mods/market/marketModel';
import type { LyricMatchSearch } from '@/components/modal/lyric-match/useLyricMatchSearch';
import type { LyricLineRule } from '@/utils/lyrics/lyricLineRules';
import { clearElectronBridge, stubElectronBridge } from '../helpers/electronBridge';

// test/unit/components/asyncDialogsLiveStatus.test.ts
// Verifies persistent LiveStatus accessibility across LyricMatchWindow, LyricFilterPatternField, LyricRuleList, LegacyModelsPrompt, ModsWorkbench, and ModDetailPane.

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key),
        i18n: { language: 'en' },
    }),
    initReactI18next: { type: '3rdParty', init: vi.fn() },
}));

vi.mock('@/components/shared/Sheet', () => ({
    Sheet: ({ children }: { children?: React.ReactNode }) => React.createElement('div', { role: 'dialog' }, children),
    SheetButton: ({ children, onClick, disabled }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
        React.createElement('button', { type: 'button', onClick, disabled }, children)
    ),
    default: ({ children }: { children?: React.ReactNode }) => React.createElement('div', { role: 'dialog' }, children),
}));

vi.mock('@/components/shared/ThemedDialog', () => ({
    default: ({
        isOpen,
        children,
        footer,
        footerNote,
    }: {
        isOpen: boolean;
        children?: React.ReactNode;
        footer?: React.ReactNode;
        footerNote?: React.ReactNode;
    }) => (isOpen ? React.createElement('div', { role: 'dialog' }, children, footerNote, footer) : null),
}));

vi.mock('@/components/modal/lyric-match/LyricPreviewPanel', () => ({
    LyricPreviewPanel: () => React.createElement('div', { 'data-testid': 'lyric-preview' }),
}));

vi.mock('@/components/shared/LoadingBars', () => ({
    LoadingBars: () => React.createElement('span', { 'data-testid': 'loading-bars' }),
}));

vi.mock('@/mods/market/ReadmeView', () => ({
    ReadmeView: ({ text }: { text: string }) => React.createElement('div', { 'data-testid': 'readme-view' }, text),
}));

vi.mock('@/mods/market/ModDetailSections', () => ({
    ModPermissionsSection: () => null,
    ModRuntimeSection: () => null,
    ModSettingsSection: () => null,
    ModVersionSection: () => null,
}));

vi.mock('@/mods/market/ModListEntry', () => ({
    ModIcon: () => React.createElement('span', { 'data-testid': 'mod-icon' }),
    Mark: ({ children }: { children?: React.ReactNode }) => React.createElement('span', null, children),
}));

import { LyricMatchWindow } from '@/components/modal/lyric-match/LyricMatchWindow';
import LyricFilterPatternField from '@/components/modal/lyric-filter/LyricFilterPatternField';
import LyricRuleList from '@/components/modal/lyric-filter/LyricRuleList';
import LegacyModelsPrompt from '@/components/modal/LegacyModelsPrompt';
import { ModDetailPane } from '@/mods/market/ModDetailPane';
import { ModsWorkbench, type ModOps } from '@/mods/market/ModsWorkbench';
import { useModsStore } from '@/mods/useModsStore';
import { useModMarketStore } from '@/mods/market/useModMarketStore';
import { useDesktopSettingsStore } from '@/stores/useDesktopSettingsStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stubClasses = {
    card: '',
    divider: '',
    warning: '',
    success: '',
    danger: '',
    preview: '',
    toggleOff: '',
} as unknown as ModManagerClasses;

const stubTheme = { accentColor: '#3b82f6', secondaryColor: '#60a5fa' } as Theme;

const stubOps: ModOps = {
    install: () => {},
    updateAll: () => {},
    uninstall: () => {},
    toggle: () => {},
    tryLoad: () => {},
    revokeRange: () => {},
    enableCommunity: () => {},
    openDirectory: () => {},
};

describe('Async dialogs and panels LiveStatus accessibility', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        clearElectronBridge();
        vi.useRealTimers();
        vi.clearAllMocks();
    });

    it('announces searching, empty results, and result count via persistent polite LiveStatus in LyricMatchWindow', () => {
        const makeSearch = (overrides: Partial<LyricMatchSearch>): LyricMatchSearch => ({
            songInfo: { title: 'Song', artist: 'Artist', album: 'Album', durationMs: 200000 },
            source: 'netease',
            sources: ['netease'],
            query: 'Song',
            results: [],
            isSearching: true,
            selectedResult: null,
            setSource: () => {},
            setQuery: () => {},
            setSelectedResult: () => {},
            submit: async () => Promise.resolve(),
            ...overrides,
        });

        const renderWindow = (search: LyricMatchSearch) => {
            act(() => {
                root.render(
                    React.createElement(LyricMatchWindow, {
                        search,
                        isDaylight: false,
                        onClose: () => {},
                        preview: { title: 'Song', artist: 'Artist', album: 'Album' },
                        savingLabel: 'Saving',
                        onSave: async () => Promise.resolve(),
                    }),
                );
            });
        };

        renderWindow(makeSearch({ isSearching: true, results: [] }));
        const live = container.querySelector('[data-testid="lyric-match-search-live"]');
        expect(live).not.toBeNull();
        expect(live?.getAttribute('role')).toBe('status');
        expect(live?.getAttribute('aria-live')).toBe('polite');
        expect(live?.textContent).toBe('localMusic.searching');

        renderWindow(makeSearch({ isSearching: false, results: [] }));
        expect(container.querySelector('[data-testid="lyric-match-search-live"]')).toBe(live);
        expect(live?.textContent).toBe('localMusic.noResults');

        renderWindow(makeSearch({
            isSearching: false,
            results: [{ id: '1', name: 'Hit', artist: 'Artist', album: 'Album', duration: 200 } as never],
        }));
        expect(container.querySelector('[data-testid="lyric-match-search-live"]')).toBe(live);
        expect(live?.textContent).toContain('search.resultCount');
        expect(live?.textContent).toContain('"n":1');
    });

    it('links LyricFilterPatternField textarea to persistent assertive LiveStatus and clears stale text when error resolves', () => {
        const renderField = (error: string | null) => {
            act(() => {
                root.render(
                    React.createElement(LyricFilterPatternField, {
                        value: '[',
                        onChange: () => {},
                        placeholder: 'regex',
                        example: '^intro',
                        error,
                    }),
                );
            });
        };

        renderField(null);
        const live = container.querySelector('[role="alert"][aria-live="assertive"]');
        const textarea = container.querySelector('textarea');
        expect(live).not.toBeNull();
        expect(live?.textContent).toBe('');
        expect(textarea?.getAttribute('aria-invalid')).toBeNull();
        expect(textarea?.getAttribute('aria-describedby')).toBeNull();

        renderField('Unterminated group');
        expect(container.querySelector('[role="alert"][aria-live="assertive"]')).toBe(live);
        expect(live?.textContent).toContain('lyricFilter.invalidRegex');
        expect(live?.textContent).toContain('Unterminated group');
        expect(textarea?.getAttribute('aria-invalid')).toBe('true');
        expect(textarea?.getAttribute('aria-describedby')).toBe(live?.getAttribute('id'));

        renderField(null);
        expect(container.querySelector('[role="alert"][aria-live="assertive"]')).toBe(live);
        expect(live?.textContent).toBe('');
        expect(textarea?.getAttribute('aria-invalid')).toBeNull();
        expect(textarea?.getAttribute('aria-describedby')).toBeNull();
    });

    it('wraps writtenInvalid and writtenSlow in persistent assertive LiveStatus span in LyricRuleList', () => {
        const rule: LyricLineRule = { id: 'w1', shape: 'written', text: 'abc', on: true };
        const renderList = (nextRule: LyricLineRule, verdict?: 'ok' | 'slow') => {
            act(() => {
                root.render(
                    React.createElement(LyricRuleList, {
                        rules: [nextRule],
                        songLines: ['hello'],
                        perRule: new Map(),
                        verdicts: verdict ? new Map([[nextRule.text, verdict]]) : new Map(),
                        hasLibrary: false,
                        onChange: () => {},
                    }),
                );
            });
        };

        renderList(rule, 'ok');
        const alertSpan = container.querySelector('span[role="alert"][aria-live="assertive"]');
        expect(alertSpan).not.toBeNull();
        expect(alertSpan?.textContent).toBe('');

        renderList({ ...rule, text: '[' }, 'ok');
        expect(container.querySelector('span[role="alert"][aria-live="assertive"]')).toBe(alertSpan);
        expect(alertSpan?.textContent).toBe('lyricFilter.writtenInvalid');

        renderList(rule, 'slow');
        expect(container.querySelector('span[role="alert"][aria-live="assertive"]')).toBe(alertSpan);
        expect(alertSpan?.textContent).toBe('lyricFilter.writtenSlow');
    });

    it('uses persistent assertive LiveStatus paragraph for cleanup failure in LegacyModelsPrompt', async () => {
        vi.useFakeTimers();
        const checkLegacyModels = vi.fn().mockResolvedValue({ dir: '/models', count: 2, bytes: 2 * 1048576 });
        const resolveLegacyModels = vi.fn().mockResolvedValue({ ok: false });
        stubElectronBridge({ checkLegacyModels, resolveLegacyModels });

        act(() => {
            root.render(React.createElement(LegacyModelsPrompt, { isDaylight: false }));
        });

        await act(async () => {
            vi.advanceTimersByTime(8000);
            await Promise.resolve();
        });

        const alertP = container.querySelector('p[role="alert"][aria-live="assertive"]');
        expect(alertP).not.toBeNull();
        expect(alertP?.textContent).toBe('');

        const deleteBtn = Array.from(container.querySelectorAll('button')).find(btn => btn.textContent?.includes('options.legacyModelsDelete'));
        expect(deleteBtn).toBeDefined();

        await act(async () => {
            deleteBtn?.click();
            await Promise.resolve();
        });

        expect(container.querySelector('p[role="alert"][aria-live="assertive"]')).toBe(alertP);
        expect(alertP?.textContent).toBe('options.legacyModelsFailed');
    });

    it('renders persistent LiveStatus for catalog loading/stale and notices in ModsWorkbench', () => {
        useModsStore.setState({
            bridgeAvailable: true,
            mods: [],
            ffmpeg: { available: true, path: null },
            directories: [],
            selectedModId: null,
            logs: [],
            startSkipped: false,
            bindEvents: vi.fn(),
            refresh: vi.fn().mockResolvedValue(undefined),
        } as never);
        useDesktopSettingsStore.setState({ modSystemEnabled: true } as never);
        useModMarketStore.setState({
            catalog: null,
            loading: true,
            error: null,
            stale: false,
            progress: {},
            autoCheck: false,
            requestedQuery: null,
            load: vi.fn().mockResolvedValue(undefined),
        } as never);

        act(() => {
            root.render(
                React.createElement(ModsWorkbench, {
                    classes: stubClasses,
                    isDaylight: false,
                    theme: stubTheme,
                }),
            );
        });

        const politeRegions = Array.from(container.querySelectorAll('[role="status"][aria-live="polite"]'));
        expect(politeRegions.some(node => node.textContent?.includes('mods.view.marketLoading'))).toBe(true);

        act(() => {
            useModMarketStore.setState({ loading: false, stale: true } as never);
        });

        const afterStale = Array.from(container.querySelectorAll('[role="status"][aria-live="polite"]'));
        expect(afterStale.some(node => node.textContent?.includes('mods.view.marketStale'))).toBe(true);
    });

    it('announces install error, runtime error, and README loading in ModDetailPane while keeping download byte counter outside live regions', () => {
        useModMarketStore.setState({
            catalog: { origin: 'https://market.example', categories: [], mods: [] },
            readmes: {},
            loadReadme: vi.fn().mockResolvedValue(undefined),
        } as never);

        const baseItem: ModViewItem = {
            key: 'mod:demo',
            id: 'demo',
            kind: 'mod',
            name: 'Demo Mod',
            description: 'Desc',
            author: 'Author',
            category: 'other',
            tags: [],
            source: false,
            version: '1.0.0',
            updatedAt: null,
            searchText: 'demo mod',
            builtin: false,
            beta: false,
            hasUpdate: false,
            rangeExpired: false,
            installed: null,
            market: {
                id: 'demo',
                name: 'Demo Mod',
                version: '1.0.0',
                page: 'https://market.example/demo',
                readmeUrl: 'https://market.example/demo/README.md',
            } as never,
            awesome: null,
        };

        const renderPane = (item: ModViewItem, progress: ModMarketProgress | null) => {
            act(() => {
                root.render(
                    React.createElement(ModDetailPane, {
                        item,
                        narrow: false,
                        progress,
                        isDaylight: false,
                        theme: stubTheme,
                        classes: stubClasses,
                        ops: stubOps,
                        onBack: () => {},
                        onNotice: () => {},
                    }),
                );
            });
        };

        renderPane(baseItem, { id: 'demo', phase: 'download', received: 512 * 1024, total: 2 * 1024 * 1024 });
        const progressEl = Array.from(container.querySelectorAll('div')).find(el => el.textContent?.includes('512 KB / 2.0 MB'));
        expect(progressEl).toBeDefined();
        expect(progressEl?.closest('[aria-live]')).toBeNull();

        const readmeLive = Array.from(container.querySelectorAll('[role="status"][aria-live="polite"]'))
            .find(node => node.textContent?.includes('mods.view.loading'));
        expect(readmeLive).toBeDefined();

        renderPane(
            {
                ...baseItem,
                installed: {
                    id: 'demo',
                    name: 'Demo Mod',
                    enabled: true,
                    error: 'runtime-crash',
                    folia: '^0.8.0',
                    permissions: [],
                    tier: 'community',
                    signature: { status: 'unsigned' },
                } as never,
            },
            { id: 'demo', phase: 'error', error: 'install-failed' },
        );

        const alerts = Array.from(container.querySelectorAll('[role="alert"][aria-live="assertive"]'));
        expect(alerts.some(node => node.textContent?.includes('mods.errors.install-failed'))).toBe(true);
        expect(alerts.some(node => node.textContent?.includes('mods.errors.runtime-crash'))).toBe(true);
    });
});
