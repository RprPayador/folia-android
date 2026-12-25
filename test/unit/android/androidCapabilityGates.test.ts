// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    isAndroidApp,
    supportsPonder,
    supportsScratchpad,
} from '../../../src/utils/androidRuntime';
import { buildSettingsNavGroups } from '../../../src/components/modal/settings/navigation/settingsNavModel';
import { buildSettingsSearchEntries, searchSettings } from '../../../src/components/modal/settings/navigation/settingsNavSearch';
import { SETTINGS_PAGE_OPTIONS } from '../../../src/components/modal/settings/pages';
import { createLibraryPlaybackPort } from '../../../src/library/app/createLibraryPlaybackPort';
import { resolveFoliaHomeActions } from '../../../src/library/core/home/foliaHomeModel';
import { COMMAND_PALETTE_COMMANDS, isCommandPaletteCommandEnabled } from '../../../src/components/command-palette/commandRegistry';
import type { CommandPaletteContext } from '../../../src/components/command-palette/types';
import type { UnifiedSong } from '../../../src/types';
import LatticeQuickActions from '../../../src/components/app/lattice/LatticeQuickActions';
import type { LatticeSongTile } from '../../../src/components/app/lattice/latticeModel';
import { WallToolsQueueIslandHeader } from '../../../src/components/wall/WallToolsQueueIslandHeader';
import type { WallToolsHost } from '../../../src/components/wall/wallToolsHost';
import { SettingsPageContext, type SettingsPageContextValue } from '../../../src/components/modal/settings/pages/settingsPageContext';

// Verifies centralized Android capability gates (supportsPonder / supportsScratchpad) across settings, search, library, wall, and command palette.

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, fallback?: string) => (typeof fallback === 'string' ? fallback : key),
            i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
        }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Object.assign(globalThis, {
    __DOCKER_STACK_VERSION__: '',
    __APP_VERSION_LABEL__: 'Folia',
    __APP_VERSION__: '0.8.2',
    __GIT_BRANCH__: 'main',
    __COMMIT_HASH__: 'abcdef0',
});

const setNativeAndroid = (enabled: boolean) => {
    const win = window as unknown as { Capacitor?: unknown };
    if (enabled) {
        win.Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };
    } else {
        delete win.Capacitor;
    }
};

const sampleSong: UnifiedSong = {
    id: 'song-1',
    name: 'Test Track',
    artists: [{ id: 'artist-1', name: 'Test Artist' }],
    album: { id: 'album-1', name: 'Test Album', coverUrl: '' },
    durationMs: 180000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: 'song-1' },
};

const createMinimalCommandContext = (currentSong: UnifiedSong | null = sampleSong): CommandPaletteContext => ({
    shared: {
        currentSong,
    },
    scope: {
        view: 'player',
        grid: null,
        directory: null,
        artist: null,
        homeList: null,
    },
    settings: {
        isGridLibraryActive: () => true,
        gpuPreference: () => 'default',
        setGpuPreference: () => {},
        openSettings: () => {},
        toggleRememberHomeCardPosition: () => {},
        playbackEntryView: 'player',
    },
} as unknown as CommandPaletteContext);

describe('Android capability gates (supportsPonder & supportsScratchpad)', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;

    beforeEach(() => {
        setNativeAndroid(false);
        container = document.createElement('div');
        document.body.appendChild(container);
    });

    afterEach(async () => {
        if (root) {
            await act(async () => {
                root?.unmount();
            });
            root = null;
        }
        container?.remove();
        container = null;
        setNativeAndroid(false);
    });

    it('returns false on Android and true on non-Android for supportsPonder and supportsScratchpad', () => {
        expect(isAndroidApp()).toBe(false);
        expect(supportsPonder()).toBe(true);
        expect(supportsScratchpad()).toBe(true);

        setNativeAndroid(true);
        expect(isAndroidApp()).toBe(true);
        expect(supportsPonder()).toBe(false);
        expect(supportsScratchpad()).toBe(false);
    });

    it('filters PONDER and SCRATCHPAD groups and options from Settings search on Android while preserving them on desktop/web', () => {
        const labelMap: Record<string, string> = {
            'options.ponderHints': '思索提示 Ponder',
            'options.ponderTouchButton': '思索触摸按钮',
            'options.scratchpadSettings': '速记簿 Scratchpad',
            'options.scratchpadShowHandle': '显示速记簿把手',
            'options.scratchpadHandlePosition': '速记簿把手位置',
            'options.scratchpadHandleStyle': '速记簿把手样式',
        };
        const t = (key: string) => labelMap[key] ?? key;

        // Non-Android: entries exist and are searchable
        setNativeAndroid(false);
        const desktopGroups = buildSettingsNavGroups(t, { isElectron: true, isAndroid: false });
        const desktopEntries = buildSettingsSearchEntries(desktopGroups, SETTINGS_PAGE_OPTIONS, t, {
            isElectron: true,
            isAndroid: false,
        });
        const desktopTargets = new Set(desktopEntries.map(entry => entry.targetId));
        expect(desktopTargets.has('ponderHints')).toBe(true);
        expect(desktopTargets.has('ponderHintVisibility')).toBe(true);
        expect(desktopTargets.has('ponderTouchButton')).toBe(true);
        expect(desktopTargets.has('scratchpadSettings')).toBe(true);
        expect(desktopTargets.has('scratchpadShowHandle')).toBe(true);
        expect(searchSettings(desktopEntries, 'ponder', 'zh-CN').length).toBeGreaterThan(0);
        expect(searchSettings(desktopEntries, '速记簿', 'zh-CN').length).toBeGreaterThan(0);

        // Android: entries are filtered out and queries return empty results
        setNativeAndroid(true);
        const androidGroups = buildSettingsNavGroups(t, { isElectron: false, isAndroid: true });
        const androidEntries = buildSettingsSearchEntries(androidGroups, SETTINGS_PAGE_OPTIONS, t, {
            isElectron: false,
            isAndroid: true,
        });
        const androidTargets = new Set(androidEntries.map(entry => entry.targetId));
        expect(androidTargets.has('ponderHints')).toBe(false);
        expect(androidTargets.has('ponderHintVisibility')).toBe(false);
        expect(androidTargets.has('ponderTouchButton')).toBe(false);
        expect(androidTargets.has('scratchpadSettings')).toBe(false);
        expect(androidTargets.has('scratchpadShowHandle')).toBe(false);
        expect(androidTargets.has('scratchpadHandlePosition')).toBe(false);
        expect(androidTargets.has('scratchpadHandleStyle')).toBe(false);
        expect(searchSettings(androidEntries, 'ponder', 'zh-CN')).toEqual([]);
        expect(searchSettings(androidEntries, '思索', 'zh-CN')).toEqual([]);
        expect(searchSettings(androidEntries, 'scratchpad', 'zh-CN')).toEqual([]);
        expect(searchSettings(androidEntries, '速记簿', 'zh-CN')).toEqual([]);
    });

    it('omits collectTracks from createLibraryPlaybackPort on Android and keeps it on non-Android', () => {
        const surface = {
            onPlaySong: vi.fn(),
            onPlayAll: vi.fn(),
            onAddAllToQueue: vi.fn(),
            onAddSongToQueue: vi.fn(),
            onAddLocalSongToQueue: vi.fn(),
            onAddNavidromeSongsToQueue: vi.fn(),
            onTogglePlayback: vi.fn(),
            localSongs: [],
        };

        setNativeAndroid(false);
        const desktopPort = createLibraryPlaybackPort(surface);
        expect(typeof desktopPort.collectTracks).toBe('function');

        setNativeAndroid(true);
        const androidPort = createLibraryPlaybackPort(surface);
        expect(androidPort.collectTracks).toBeUndefined();
    });

    it('excludes folia-open-scratchpad from resolveFoliaHomeActions on Android', () => {
        setNativeAndroid(false);
        const desktopIds = resolveFoliaHomeActions({ reorderableCount: 2, importingPlaylist: false }).map(action => action.id);
        expect(desktopIds).toContain('folia-open-scratchpad');

        setNativeAndroid(true);
        const androidIds = resolveFoliaHomeActions({ reorderableCount: 2, importingPlaylist: false }).map(action => action.id);
        expect(androidIds).not.toContain('folia-open-scratchpad');
        expect(androidIds).toContain('folia-new-playlist');
    });

    it('disables Ponder and Scratchpad commands on Android while keeping song-notes-mark-moment enabled', () => {
        const alwaysAvailableGatedIds = [
            'scratchpad-toggle',
            'scratchpad-collect-current',
            'scratchpad-handle-toggle',
            'settings-scratchpad',
            'ponder-current-page',
            'settings-ponder-hints',
            'ponder-touch-button-toggle',
            'song-notes-write',
        ];
        const ponderHintOptionIds = [
            'ponder-hints-always',
            'ponder-hints-unseen',
            'ponder-hints-off',
        ] as const;
        const contextUnseen = createMinimalCommandContext(sampleSong);
        contextUnseen.settings.ponderHintVisibility = 'unseen';
        const contextAlways = createMinimalCommandContext(sampleSong);
        contextAlways.settings.ponderHintVisibility = 'always';

        setNativeAndroid(false);
        for (const id of alwaysAvailableGatedIds) {
            const cmd = COMMAND_PALETTE_COMMANDS.find(item => item.id === id);
            expect(cmd, `Command ${id} should exist`).toBeDefined();
            expect(isCommandPaletteCommandEnabled(cmd!, contextUnseen)).toBe(true);
        }
        expect(isCommandPaletteCommandEnabled(COMMAND_PALETTE_COMMANDS.find(item => item.id === 'ponder-hints-always')!, contextUnseen)).toBe(true);
        expect(isCommandPaletteCommandEnabled(COMMAND_PALETTE_COMMANDS.find(item => item.id === 'ponder-hints-off')!, contextUnseen)).toBe(true);
        expect(isCommandPaletteCommandEnabled(COMMAND_PALETTE_COMMANDS.find(item => item.id === 'ponder-hints-unseen')!, contextUnseen)).toBe(false);
        expect(isCommandPaletteCommandEnabled(COMMAND_PALETTE_COMMANDS.find(item => item.id === 'ponder-hints-unseen')!, contextAlways)).toBe(true);
        expect(isCommandPaletteCommandEnabled(COMMAND_PALETTE_COMMANDS.find(item => item.id === 'ponder-hints-always')!, contextAlways)).toBe(false);

        setNativeAndroid(true);
        for (const id of [...alwaysAvailableGatedIds, ...ponderHintOptionIds]) {
            const cmd = COMMAND_PALETTE_COMMANDS.find(item => item.id === id);
            expect(cmd, `Command ${id} should exist`).toBeDefined();
            expect(isCommandPaletteCommandEnabled(cmd!, contextUnseen)).toBe(false);
            expect(isCommandPaletteCommandEnabled(cmd!, contextAlways)).toBe(false);
            expect(isCommandPaletteCommandEnabled(cmd!)).toBe(false);
        }

        const markMoment = COMMAND_PALETTE_COMMANDS.find(item => item.id === 'song-notes-mark-moment');
        expect(markMoment).toBeDefined();
        expect(isCommandPaletteCommandEnabled(markMoment!, contextUnseen)).toBe(true);
    });

    it('hides help-page-ponder and scratchpad shortcut in HelpPage on Android while preserving release notes', async () => {
        const { default: HelpPage } = await import('../../../src/components/modal/settings/pages/HelpPage');
        const settingsCtx = {
            isElectron: false,
            isAndroid: false,
            isDaylight: false,
            viewProps: {
                desktop: {
                    model: {
                        electronSettings: {},
                        updateStatus: null,
                        updateBadgeLabel: '',
                        canEnableAutoUpdate: false,
                        onCheckForUpdates: vi.fn(),
                        onToggleUpdateCheck: vi.fn(),
                        onToggleAutoUpdate: vi.fn(),
                        onUpdateChannelChange: vi.fn(),
                    },
                    preferences: {},
                },
            },
        } as unknown as SettingsPageContextValue;

        const renderHelp = () => React.createElement(
            SettingsPageContext.Provider,
            { value: settingsCtx },
            React.createElement(HelpPage, {
                onOpenReleaseNotes: vi.fn(),
                onOpenAiHelp: vi.fn(),
                onProjectLabelClick: vi.fn(),
            }),
        );

        setNativeAndroid(true);
        root = createRoot(container!);
        await act(async () => {
            root!.render(renderHelp());
        });

        expect(container!.querySelector('[data-testid="help-release-notes"]')).not.toBeNull();
        expect(container!.querySelector('[data-testid="help-page-ponder"]')).toBeNull();
        expect(container!.textContent).not.toContain('Scratchpad');

        setNativeAndroid(false);
        await act(async () => {
            root!.render(renderHelp());
        });

        expect(container!.querySelector('[data-testid="help-page-ponder"]')).not.toBeNull();
        expect(container!.textContent).toContain('Scratchpad');
    });

    it('hides LatticeQuickActions collect button on Android while keeping it on non-Android', async () => {
        const tile = {
            kind: 'song' as const,
            id: 'tile-1',
            song: sampleSong,
            coverUrl: '',
            title: 'Test Track',
            subtitle: 'Test Artist',
            artist: 'Test Artist',
            queueIndex: 0,
            section: 'queue',
        } as unknown as LatticeSongTile;

        setNativeAndroid(true);
        root = createRoot(container!);
        await act(async () => {
            root!.render(React.createElement(LatticeQuickActions, { tile, width: 200, expanded: true }));
        });
        expect(container!.querySelector('[data-lattice-action="collect"]')).toBeNull();

        setNativeAndroid(false);
        await act(async () => {
            root!.render(React.createElement(LatticeQuickActions, { tile, width: 200, expanded: true }));
        });
        expect(container!.querySelector('[data-lattice-action="collect"]')).not.toBeNull();
    });

    it('hides WallToolsQueueIslandHeader scratchpad button on Android while keeping search action', async () => {
        const searchProps = {
            open: false,
            query: '',
            inputRef: { current: null },
            onOpen: vi.fn(),
            onClose: vi.fn(),
            onQueryChange: vi.fn(),
            onKeyDown: vi.fn(),
        };

        const mockHost = {} as unknown as WallToolsHost;
        const renderHeader = () => React.createElement(WallToolsQueueIslandHeader, {
            count: 3,
            readOnly: false,
            canSave: false,
            host: mockHost,
            search: searchProps,
            announce: vi.fn(),
            isDragging: () => false,
            onOpenScratchpad: vi.fn(),
        });

        setNativeAndroid(true);
        root = createRoot(container!);
        await act(async () => {
            root!.render(renderHeader());
        });
        expect(container!.querySelector('[data-queue-island-action="scratchpad"]')).toBeNull();
        expect(container!.querySelector('[data-queue-island-action="search"]')).not.toBeNull();

        setNativeAndroid(false);
        await act(async () => {
            root!.render(renderHeader());
        });
        expect(container!.querySelector('[data-queue-island-action="scratchpad"]')).not.toBeNull();
    });
});
