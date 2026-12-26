// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { act, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSettingsNavGroups, SETTINGS_NAV_GROUP_SPECS, type SettingsSectionId } from '../../../src/components/modal/settings/navigation/settingsNavModel';
import { buildSettingsSearchEntries } from '../../../src/components/modal/settings/navigation/settingsNavSearch';

// test/unit/android/desktopBootstrapAndSettingsLazy.test.ts
// Verifies lazy loading of desktop/OBS secondary window surfaces in src/bootstrap.tsx and
// electronOnly settings pages (desktop, remote, mods) with decoupled search metadata.

const REPO_ROOT = path.resolve(__dirname, '../../..');
const REACT_LAZY_TYPE = Symbol.for('react.lazy');

const readRepoFile = (relativePath: string): string => (
    fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8')
);

const flushMicrotasks = async (turns = 6): Promise<void> => {
    for (let i = 0; i < turns; i += 1) {
        await Promise.resolve();
    }
};

const BOOTSTRAP_MOCK_MODULES = [
    '../../../src/i18n/config',
    '../../../src/index.css',
    '../../../src/stores/useMotionSettingsStore',
    '../../../src/components/AppSplashGate',
    '../../../src/components/RootErrorBoundary',
    '../../../src/components/MotionConfigRoot',
    '../../../src/services/localCoverRuntime',
    '../../../src/components/app/home/foliumHomePageDismissal',
    '../../../src/library/app/installLibrarySuiteChromeCommands',
    '../../../src/components/command-palette/providerSearchCommandsInstaller',
    '../../../src/components/command-palette/sourceSwitchCommandsInstaller',
    '../../../src/components/command-palette/songNoteTagCommandsInstaller',
    '../../../src/mods/ipc',
    '../../../src/services/onlineMusic/web',
    '../../../src/mods/runtime/mainWindowStart',
    '../../../src/utils/nativeDragGuard',
    '../../../src/components/visualizer/prewarmVisualizers',
    '../../../src/services/navidromeServerPreset',
    '../../../src/services/navidromeService',
    '../../../src/stores/useLibraryStore',
    '../../../src/services/uiZoomRuntime',
    '../../../src/utils/startupRecovery',
    '../../../src/utils/appSurface',
    '../../../src/App',
    '../../../src/components/remote/RemoteControlApp',
    '../../../src/components/obs/ObsBrowserSourceApp',
    '../../../src/components/obs/ObsNowPlayingSourceApp',
    '../../../src/components/obs/ObsPlayerCapSourceApp',
    '../../../src/components/perfCheck/PerfCheckApp',
    'react-dom/client',
] as const;

describe('src/bootstrap.tsx desktop secondary surface lazy loading', () => {
    const roots: Root[] = [];
    const containers: HTMLDivElement[] = [];

    afterEach(async () => {
        for (const root of roots.splice(0)) {
            await act(async () => {
                root.unmount();
            });
        }
        for (const container of containers.splice(0)) {
            container.remove();
        }
        document.body.innerHTML = '';
        for (const modulePath of BOOTSTRAP_MOCK_MODULES) {
            vi.doUnmock(modulePath);
        }
        vi.resetModules();
        vi.clearAllMocks();
    });

    it('declares RemoteControlApp and OBS source apps via React.lazy with React.Suspense boundaries', () => {
        const source = readRepoFile('src/bootstrap.tsx');

        expect(source).not.toMatch(/^import\s+RemoteControlApp\s+from\s+/m);
        expect(source).not.toMatch(/^import\s+ObsBrowserSourceApp\s+from\s+/m);
        expect(source).not.toMatch(/^import\s+ObsNowPlayingSourceApp\s+from\s+/m);
        expect(source).not.toMatch(/^import\s+ObsPlayerCapSourceApp\s+from\s+/m);

        expect(source).toMatch(/const\s+RemoteControlApp\s*=\s*React\.lazy\(\(\)\s*=>\s*import\(['"]\.\/components\/remote\/RemoteControlApp['"]\)\)/);
        expect(source).toMatch(/const\s+ObsBrowserSourceApp\s*=\s*React\.lazy\(\(\)\s*=>\s*import\(['"]\.\/components\/obs\/ObsBrowserSourceApp['"]\)\)/);
        expect(source).toMatch(/const\s+ObsNowPlayingSourceApp\s*=\s*React\.lazy\(\(\)\s*=>\s*import\(['"]\.\/components\/obs\/ObsNowPlayingSourceApp['"]\)\)/);
        expect(source).toMatch(/const\s+ObsPlayerCapSourceApp\s*=\s*React\.lazy\(\(\)\s*=>\s*import\(['"]\.\/components\/obs\/ObsPlayerCapSourceApp['"]\)\)/);

        expect(source).toContain('<React.Suspense fallback={null}><ObsNowPlayingSourceApp /></React.Suspense>');
        expect(source).toContain('<React.Suspense fallback={null}><ObsPlayerCapSourceApp /></React.Suspense>');
        expect(source).toContain('<React.Suspense fallback={null}><ObsBrowserSourceApp /></React.Suspense>');
        expect(source).toContain('<React.Suspense fallback={null}><RemoteControlApp /></React.Suspense>');
    });

    const mountBootstrapWithSurface = async (surface: {
        isMainAppSurface: boolean;
        isRemoteControlSurface: boolean;
        isObsBrowserSourceSurface: boolean;
        isPerfCheckSurface: boolean;
        obsSourceKind: 'default' | 'now-playing' | 'playercap';
    }) => {
        vi.resetModules();
        (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

        const rootEl = document.createElement('div');
        rootEl.id = 'root';
        document.body.appendChild(rootEl);
        containers.push(rootEl);

        const loaded = {
            mainApp: vi.fn(),
            remoteControl: vi.fn(),
            obsBrowser: vi.fn(),
            obsNowPlaying: vi.fn(),
            obsPlayerCap: vi.fn(),
            perfCheck: vi.fn(),
        };

        vi.doMock('../../../src/i18n/config', () => ({}));
        vi.doMock('../../../src/index.css', () => ({}));
        vi.doMock('../../../src/stores/useMotionSettingsStore', () => ({}));
        vi.doMock('../../../src/components/AppSplashGate', () => ({
            default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        }));
        vi.doMock('../../../src/components/RootErrorBoundary', () => ({
            default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        }));
        vi.doMock('../../../src/components/MotionConfigRoot', () => ({
            MotionConfigRoot: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        }));
        vi.doMock('../../../src/services/localCoverRuntime', () => ({ initializeLocalCoverRuntime: vi.fn() }));
        vi.doMock('../../../src/components/app/home/foliumHomePageDismissal', () => ({ installFoliumHomePageDismissal: vi.fn() }));
        vi.doMock('../../../src/library/app/installLibrarySuiteChromeCommands', () => ({ installLibrarySuiteChromeCommands: vi.fn() }));
        vi.doMock('../../../src/components/command-palette/providerSearchCommandsInstaller', () => ({ installProviderSearchCommands: vi.fn() }));
        vi.doMock('../../../src/components/command-palette/sourceSwitchCommandsInstaller', () => ({ installSourceSwitchCommands: vi.fn() }));
        vi.doMock('../../../src/components/command-palette/songNoteTagCommandsInstaller', () => ({ installSongNoteTagCommands: vi.fn() }));
        vi.doMock('../../../src/mods/ipc', () => ({ isModsBridgeAvailable: () => true }));
        vi.doMock('../../../src/services/onlineMusic/web', () => ({ registerWebSources: vi.fn() }));
        vi.doMock('../../../src/mods/runtime/mainWindowStart', () => ({
            noteFoliumFirstScreenMounted: vi.fn(),
            startFoliumForMainWindow: vi.fn(async () => undefined),
        }));
        vi.doMock('../../../src/utils/nativeDragGuard', () => ({ installNativeDragGuard: vi.fn() }));
        vi.doMock('../../../src/components/visualizer/prewarmVisualizers', () => ({
            prewarmSavedVisualizer: vi.fn(),
            prewarmVisualizersWhenIdle: vi.fn(),
        }));
        vi.doMock('../../../src/services/navidromeServerPreset', () => ({
            bootNavidromeServerPreset: vi.fn(async () => 'skipped'),
        }));
        vi.doMock('../../../src/services/navidromeService', () => ({ isNavidromeEnabled: () => false }));
        vi.doMock('../../../src/stores/useLibraryStore', () => ({ setNavidromeEnabledState: vi.fn() }));
        vi.doMock('../../../src/services/uiZoomRuntime', () => ({ installUiZoom: vi.fn() }));
        vi.doMock('../../../src/utils/startupRecovery', () => ({
            runStartupStep: (_scope: string, _label: string, step: () => void) => {
                step();
                return true;
            },
        }));
        vi.doMock('../../../src/utils/appSurface', () => surface);

        vi.doMock('../../../src/App', () => ({
            default: () => {
                loaded.mainApp();
                return React.createElement('div', { 'data-testid': 'surface-main-app' });
            },
        }));
        vi.doMock('../../../src/components/remote/RemoteControlApp', () => {
            loaded.remoteControl();
            return { default: () => React.createElement('div', { 'data-testid': 'surface-remote-control' }) };
        });
        vi.doMock('../../../src/components/obs/ObsBrowserSourceApp', () => {
            loaded.obsBrowser();
            return { default: () => React.createElement('div', { 'data-testid': 'surface-obs-browser' }) };
        });
        vi.doMock('../../../src/components/obs/ObsNowPlayingSourceApp', () => {
            loaded.obsNowPlaying();
            return { default: () => React.createElement('div', { 'data-testid': 'surface-obs-now-playing' }) };
        });
        vi.doMock('../../../src/components/obs/ObsPlayerCapSourceApp', () => {
            loaded.obsPlayerCap();
            return { default: () => React.createElement('div', { 'data-testid': 'surface-obs-playercap' }) };
        });
        vi.doMock('../../../src/components/perfCheck/PerfCheckApp', () => {
            loaded.perfCheck();
            return { default: () => React.createElement('div', { 'data-testid': 'surface-perf-check' }) };
        });

        let createdRoot: Root | null = null;
        vi.doMock('react-dom/client', () => ({
            default: {
                createRoot: (el: Element) => {
                    createdRoot = createRoot(el);
                    roots.push(createdRoot);
                    return createdRoot;
                },
            },
        }));

        await act(async () => {
            await import('../../../src/bootstrap');
            await flushMicrotasks();
        });

        return { rootEl, loaded };
    };

    it('mounts main App without importing RemoteControlApp or OBS apps', async () => {
        const { rootEl, loaded } = await mountBootstrapWithSurface({
            isMainAppSurface: true,
            isRemoteControlSurface: false,
            isObsBrowserSourceSurface: false,
            isPerfCheckSurface: false,
            obsSourceKind: 'default',
        });

        expect(rootEl.querySelector('[data-testid="surface-main-app"]')).not.toBeNull();
        expect(loaded.mainApp).toHaveBeenCalled();
        expect(loaded.remoteControl).not.toHaveBeenCalled();
        expect(loaded.obsBrowser).not.toHaveBeenCalled();
        expect(loaded.obsNowPlaying).not.toHaveBeenCalled();
        expect(loaded.obsPlayerCap).not.toHaveBeenCalled();
    });

    it('lazy-loads only RemoteControlApp on the remote-control surface', async () => {
        const { rootEl, loaded } = await mountBootstrapWithSurface({
            isMainAppSurface: false,
            isRemoteControlSurface: true,
            isObsBrowserSourceSurface: false,
            isPerfCheckSurface: false,
            obsSourceKind: 'default',
        });

        expect(rootEl.querySelector('[data-testid="surface-remote-control"]')).not.toBeNull();
        expect(loaded.remoteControl).toHaveBeenCalledTimes(1);
        expect(loaded.mainApp).not.toHaveBeenCalled();
        expect(loaded.obsBrowser).not.toHaveBeenCalled();
        expect(loaded.obsNowPlaying).not.toHaveBeenCalled();
        expect(loaded.obsPlayerCap).not.toHaveBeenCalled();
    });

    it.each([
        ['default', 'surface-obs-browser', 'obsBrowser'],
        ['now-playing', 'surface-obs-now-playing', 'obsNowPlaying'],
        ['playercap', 'surface-obs-playercap', 'obsPlayerCap'],
    ] as const)('lazy-loads only the %s OBS source app on its surface', async (obsSourceKind, testId, expectedLoader) => {
        const { rootEl, loaded } = await mountBootstrapWithSurface({
            isMainAppSurface: false,
            isRemoteControlSurface: false,
            isObsBrowserSourceSurface: true,
            isPerfCheckSurface: false,
            obsSourceKind,
        });

        expect(rootEl.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();
        expect(loaded[expectedLoader]).toHaveBeenCalledTimes(1);
        expect(loaded.mainApp).not.toHaveBeenCalled();
        expect(loaded.remoteControl).not.toHaveBeenCalled();
    });
});

describe('electronOnly settings pages lazy loading and search metadata decoupling', () => {
    const roots: Root[] = [];
    const containers: HTMLDivElement[] = [];

    afterEach(async () => {
        for (const root of roots.splice(0)) {
            await act(async () => {
                root.unmount();
            });
        }
        for (const container of containers.splice(0)) {
            container.remove();
        }
        vi.doUnmock('../../../src/components/modal/settings/pages/DesktopPage');
        vi.doUnmock('../../../src/components/modal/settings/pages/RemotePage');
        vi.doUnmock('../../../src/components/modal/settings/pages/ModsPage');
        vi.resetModules();
        vi.clearAllMocks();
    });

    it('avoids static imports of DesktopPage, RemotePage, and ModsPage in settings/pages/index.ts and wraps ActivePage in Suspense', () => {
        const pagesIndex = readRepoFile('src/components/modal/settings/pages/index.ts');
        expect(pagesIndex).not.toMatch(/import\s+.*from\s+['"]\.\/DesktopPage['"]/);
        expect(pagesIndex).not.toMatch(/import\s+.*from\s+['"]\.\/RemotePage['"]/);
        expect(pagesIndex).not.toMatch(/import\s+.*from\s+['"]\.\/ModsPage['"]/);

        expect(pagesIndex).toMatch(/lazy\(\(\)\s*=>\s*import\(['"]\.\/DesktopPage['"]\)\)/);
        expect(pagesIndex).toMatch(/lazy\(\(\)\s*=>\s*import\(['"]\.\/RemotePage['"]\)\)/);
        expect(pagesIndex).toMatch(/lazy\(\(\)\s*=>\s*import\(['"]\.\/ModsPage['"]\)\)/);

        const optionsMeta = readRepoFile('src/components/modal/settings/pages/electronOnlyPageOptions.ts');
        expect(optionsMeta).toMatch(/from\s+['"]\.\.\/kit\/options['"]/);
        expect(optionsMeta).not.toMatch(/from\s+['"]\.\.\/kit['"]/);
        expect(optionsMeta).not.toMatch(/DesktopPage|RemotePage|ModsPage|AlphaExportFfmpegGroup|useDesktopSettingsStore|useModMarketStore/);

        const settingsModal = readRepoFile('src/components/modal/SettingsModal.tsx');
        expect(settingsModal).toMatch(/<Suspense\s+fallback=\{null\}>\s*<ActivePage\s*\/>\s*<\/Suspense>/);
    });

    it('keeps Record<SettingsSectionId, ...> completeness and exposes desktop/remote/mods as React.lazy components', async () => {
        const { SETTINGS_PAGES, SETTINGS_PAGE_OPTIONS } = await import('../../../src/components/modal/settings/pages');
        const allSectionIds = SETTINGS_NAV_GROUP_SPECS.flatMap(group => group.sections.map(section => section.id));

        expect(Object.keys(SETTINGS_PAGES).sort()).toEqual([...allSectionIds].sort());
        expect(Object.keys(SETTINGS_PAGE_OPTIONS).sort()).toEqual([...allSectionIds].sort());

        for (const lazySection of ['desktop', 'remote', 'mods'] as const satisfies SettingsSectionId[]) {
            const page = SETTINGS_PAGES[lazySection] as unknown as { $$typeof?: symbol };
            expect(page.$$typeof, `${lazySection} should be React.lazy`).toBe(REACT_LAZY_TYPE);
            expect(SETTINGS_PAGE_OPTIONS[lazySection].length).toBeGreaterThan(0);
        }

        // Non-electronOnly pages stay eager function components.
        expect(typeof SETTINGS_PAGES.appearance).toBe('function');
        expect(typeof SETTINGS_PAGES.playback).toBe('function');
        expect(typeof SETTINGS_PAGES.general).toBe('function');
    }, 15000);

    it('preserves desktop settings search entries while excluding desktop/remote/mods on Android', async () => {
        const { SETTINGS_PAGE_OPTIONS } = await import('../../../src/components/modal/settings/pages');
        const echo = (key: string) => key;

        const desktopGroups = buildSettingsNavGroups(echo, { isElectron: true, isAndroid: false });
        const desktopEntries = buildSettingsSearchEntries(desktopGroups, SETTINGS_PAGE_OPTIONS, echo, {
            isElectron: true,
            isAndroid: false,
        });
        const desktopTargets = new Set(desktopEntries.map(entry => `${entry.sectionId}:${entry.targetId ?? ''}`));

        expect(desktopTargets.has('desktop:uiZoom')).toBe(true);
        expect(desktopTargets.has('desktop:minimizeToTray')).toBe(true);
        expect(desktopTargets.has('desktop:wallpaperMode')).toBe(true);
        expect(desktopTargets.has('remote:remoteControlOpen')).toBe(true);
        expect(desktopTargets.has('remote:remoteLyricPairs')).toBe(true);
        expect(desktopTargets.has('remote:alphaExportFfmpeg')).toBe(true);
        expect(desktopTargets.has('mods:enableModSystem')).toBe(true);
        expect(desktopTargets.has('mods:enableCommunityMods')).toBe(true);
        expect(desktopTargets.has('mods:modMarket')).toBe(true);

        const androidGroups = buildSettingsNavGroups(echo, { isElectron: false, isAndroid: true });
        const androidEntries = buildSettingsSearchEntries(androidGroups, SETTINGS_PAGE_OPTIONS, echo, {
            isElectron: false,
            isAndroid: true,
        });
        const androidSections = new Set(androidEntries.map(entry => entry.sectionId));

        expect(androidSections.has('desktop')).toBe(false);
        expect(androidSections.has('remote')).toBe(false);
        expect(androidSections.has('mods')).toBe(false);
    });

    it('resolves and renders lazy desktop, remote, and mods pages inside Suspense', async () => {
        vi.resetModules();
        (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

        vi.doMock('../../../src/components/modal/settings/pages/DesktopPage', () => ({
            default: () => React.createElement('div', { 'data-testid': 'lazy-desktop-page' }),
        }));
        vi.doMock('../../../src/components/modal/settings/pages/RemotePage', () => ({
            default: () => React.createElement('div', { 'data-testid': 'lazy-remote-page' }),
        }));
        vi.doMock('../../../src/components/modal/settings/pages/ModsPage', () => ({
            default: () => React.createElement('div', { 'data-testid': 'lazy-mods-page' }),
        }));

        const { SETTINGS_PAGES } = await import('../../../src/components/modal/settings/pages');
        const container = document.createElement('div');
        document.body.appendChild(container);
        containers.push(container);
        const root = createRoot(container);
        roots.push(root);

        for (const [section, testId] of [
            ['desktop', 'lazy-desktop-page'],
            ['remote', 'lazy-remote-page'],
            ['mods', 'lazy-mods-page'],
        ] as const) {
            const LazyPage = SETTINGS_PAGES[section];
            await act(async () => {
                root.render(React.createElement(Suspense, { fallback: null }, React.createElement(LazyPage)));
                await flushMicrotasks();
            });
            expect(container.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();
        }
    });
});
