import fs from 'node:fs';
import path from 'node:path';
import type { PluginOption } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ANDROID_TRIMMED_DESKTOP_MODULES,
    androidTrimDesktopModulesPlugin,
    resolveViteBuildInputs,
} from '../../../dev/android/androidBuildTrim.mjs';
import viteConfig from '../../../vite.config';

// Verifies Android-specific Vite build trimming, plugin resolution stubs, and App.tsx static-import isolation.

const REPO_ROOT = path.resolve(__dirname, '../../..');

function collectPluginNames(plugins: PluginOption[] | undefined): string[] {
    const names: string[] = [];
    const visit = (item: PluginOption) => {
        if (!item) return;
        if (Array.isArray(item)) {
            for (const nested of item) {
                visit(nested);
            }
            return;
        }
        if (typeof item === 'object' && 'name' in item && typeof item.name === 'string') {
            names.push(item.name);
        }
    };
    if (plugins) {
        for (const p of plugins) {
            visit(p);
        }
    }
    return names;
}

describe('Android Vite build trimming & module isolation contract', () => {
    const originalAndroidEnv = process.env.VITE_ANDROID_APP;
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        // Prevent vite.config.ts version-name fetch from touching the network during unit tests.
        globalThis.fetch = vi.fn(async () => ({
            ok: false,
            text: async () => '',
        })) as unknown as typeof fetch;
    });

    afterEach(() => {
        if (originalAndroidEnv === undefined) {
            delete process.env.VITE_ANDROID_APP;
        } else {
            process.env.VITE_ANDROID_APP = originalAndroidEnv;
        }
        globalThis.fetch = originalFetch;
    });

    it('keeps only index.html in Android build inputs and preserves all HTML entries in desktop/web builds', () => {
        expect(resolveViteBuildInputs(true)).toEqual({
            main: 'index.html',
        });
        expect(resolveViteBuildInputs(false)).toEqual({
            main: 'index.html',
            stageClient: 'stage-client.html',
            modExport: 'mod-export.html',
        });
    });

    it('stubs all Android-trimmed desktop modules when enabled and passes through when disabled', () => {
        const enabledPlugin = androidTrimDesktopModulesPlugin(true, REPO_ROOT);
        const disabledPlugin = androidTrimDesktopModulesPlugin(false, REPO_ROOT);
        const resolveEnabled = enabledPlugin.resolveId as (source: string, importer?: string) => string | null;
        const loadEnabled = enabledPlugin.load as (id: string) => string | null;
        const resolveDisabled = disabledPlugin.resolveId as (source: string, importer?: string) => string | null;
        const loadDisabled = disabledPlugin.load as (id: string) => string | null;

        const appImporter = path.join(REPO_ROOT, 'src', 'App.tsx');

        for (const moduleKey of Object.keys(ANDROID_TRIMMED_DESKTOP_MODULES)) {
            const relFromApp = `./${moduleKey.replace(/^src\//, '')}`;
            const aliasImport = `@/${moduleKey.replace(/^src\//, '')}`;
            const absImport = path.join(REPO_ROOT, `${moduleKey}.tsx`);

            for (const specifier of [relFromApp, aliasImport, absImport]) {
                const resolvedId = resolveEnabled(specifier, appImporter);
                expect(resolvedId, `Expected ${specifier} to resolve to virtual stub`).toBe(
                    `\0folia-android-desktop-stub:${moduleKey}`,
                );
                const stubCode = loadEnabled(resolvedId!);
                expect(typeof stubCode).toBe('string');
                expect(stubCode!.length).toBeGreaterThan(0);

                // Desktop/Web build must never intercept or stub these modules.
                expect(resolveDisabled(specifier, appImporter)).toBeNull();
                expect(loadDisabled(resolvedId!)).toBeNull();
            }
        }

        // Non-trimmed shared modules (including ReleaseNotesDialog used by HelpPage on Android) must not be intercepted.
        expect(resolveEnabled('./components/modal/ReleaseNotesDialog', appImporter)).toBeNull();
        expect(resolveEnabled('./components/app/Home', appImporter)).toBeNull();
        expect(resolveEnabled('react', appImporter)).toBeNull();
        expect(resolveEnabled('virtual:pwa-register', appImporter)).toBeNull();
    });

    it('covers all 7 original desktop host modules, 9 pure-desktop lazy entries, and PerfCheckOffer from their real importers', () => {
        const expectedTrimmedModules = [
            'src/components/app/desktop/DesktopElectronHost',
            'src/components/ponder/PonderHost',
            'src/components/app/scratchpad/ScratchpadHost',
            'src/components/app/PlayerPanel',
            'src/components/modal/LegacyModelsPrompt',
            'src/components/modal/UserGuideModal',
            'src/components/modal/playback-entry-view/PlaybackEntryViewPrompt',
            'src/components/remote/RemoteControlApp',
            'src/components/obs/ObsBrowserSourceApp',
            'src/components/obs/ObsNowPlayingSourceApp',
            'src/components/obs/ObsPlayerCapSourceApp',
            'src/components/perfCheck/PerfCheckApp',
            'src/components/modal/settings/pages/DesktopPage',
            'src/components/modal/settings/pages/RemotePage',
            'src/components/modal/settings/pages/ModsPage',
            'src/mods/market/ModsWindow',
            'src/components/perfCheck/PerfCheckOffer',
        ];

        for (const moduleKey of expectedTrimmedModules) {
            expect(ANDROID_TRIMMED_DESKTOP_MODULES).toHaveProperty(moduleKey);
        }

        const enabledPlugin = androidTrimDesktopModulesPlugin(true, REPO_ROOT);
        const disabledPlugin = androidTrimDesktopModulesPlugin(false, REPO_ROOT);
        const resolveEnabled = enabledPlugin.resolveId as (source: string, importer?: string) => string | null;
        const loadEnabled = enabledPlugin.load as (id: string) => string | null;
        const resolveDisabled = disabledPlugin.resolveId as (source: string, importer?: string) => string | null;

        const realImportCases: Array<{ importer: string; specifier: string; key: string; expectedExports: string[] }> = [
            {
                importer: path.join(REPO_ROOT, 'src/bootstrap.tsx'),
                specifier: './components/remote/RemoteControlApp',
                key: 'src/components/remote/RemoteControlApp',
                expectedExports: ['export default'],
            },
            {
                importer: path.join(REPO_ROOT, 'src/bootstrap.tsx'),
                specifier: './components/obs/ObsBrowserSourceApp',
                key: 'src/components/obs/ObsBrowserSourceApp',
                expectedExports: ['export default'],
            },
            {
                importer: path.join(REPO_ROOT, 'src/bootstrap.tsx'),
                specifier: './components/obs/ObsNowPlayingSourceApp',
                key: 'src/components/obs/ObsNowPlayingSourceApp',
                expectedExports: ['export default'],
            },
            {
                importer: path.join(REPO_ROOT, 'src/bootstrap.tsx'),
                specifier: './components/obs/ObsPlayerCapSourceApp',
                key: 'src/components/obs/ObsPlayerCapSourceApp',
                expectedExports: ['export default'],
            },
            {
                importer: path.join(REPO_ROOT, 'src/bootstrap.tsx'),
                specifier: './components/perfCheck/PerfCheckApp',
                key: 'src/components/perfCheck/PerfCheckApp',
                expectedExports: ['export default'],
            },
            {
                importer: path.join(REPO_ROOT, 'src/components/modal/settings/pages/index.ts'),
                specifier: './DesktopPage',
                key: 'src/components/modal/settings/pages/DesktopPage',
                expectedExports: ['export const OPTIONS', 'export default'],
            },
            {
                importer: path.join(REPO_ROOT, 'src/components/modal/settings/pages/index.ts'),
                specifier: './RemotePage',
                key: 'src/components/modal/settings/pages/RemotePage',
                expectedExports: ['export const OPTIONS', 'export default'],
            },
            {
                importer: path.join(REPO_ROOT, 'src/components/modal/settings/pages/index.ts'),
                specifier: './ModsPage',
                key: 'src/components/modal/settings/pages/ModsPage',
                expectedExports: ['export const OPTIONS', 'export default'],
            },
            {
                importer: path.join(REPO_ROOT, 'src/components/modal/SettingsModal.tsx'),
                specifier: '../../mods/market/ModsWindow',
                key: 'src/mods/market/ModsWindow',
                expectedExports: ['export default'],
            },
            {
                importer: path.join(REPO_ROOT, 'src/components/app/dialogs/AppDialogs.tsx'),
                specifier: '../../perfCheck/PerfCheckOffer',
                key: 'src/components/perfCheck/PerfCheckOffer',
                expectedExports: ['export const PERF_CHECK_OFFERED_KEY', 'export default'],
            },
        ];

        for (const { importer, specifier, key, expectedExports } of realImportCases) {
            const resolvedId = resolveEnabled(specifier, importer);
            expect(resolvedId).toBe(`\0folia-android-desktop-stub:${key}`);
            const code = loadEnabled(resolvedId!);
            expect(code).not.toBeNull();
            for (const exportToken of expectedExports) {
                expect(code).toContain(exportToken);
            }
            expect(resolveDisabled(specifier, importer)).toBeNull();
        }
    });

    it('emits only tiny stub chunks (if dist/assets exists from an Android build) for trimmed desktop modules', () => {
        const assetsDir = path.join(REPO_ROOT, 'dist', 'assets');
        const indexHtmlPath = path.join(REPO_ROOT, 'dist', 'index.html');
        if (!fs.existsSync(assetsDir) || !fs.existsSync(indexHtmlPath)) {
            return;
        }
        // Only inspect when dist/ is an Android build (no stage-client.html / mod-export.html).
        if (fs.existsSync(path.join(REPO_ROOT, 'dist', 'stage-client.html'))) {
            return;
        }

        const assetFiles = fs.readdirSync(assetsDir);
        const trimmedPrefixes = [
            'RemoteControlApp-',
            'ObsBrowserSourceApp-',
            'ObsNowPlayingSourceApp-',
            'ObsPlayerCapSourceApp-',
            'PerfCheckApp-',
            'DesktopPage-',
            'RemotePage-',
            'ModsPage-',
            'ModsWindow-',
            'PerfCheckOffer-',
        ];

        for (const prefix of trimmedPrefixes) {
            const matches = assetFiles.filter((name) => name.startsWith(prefix) && name.endsWith('.js'));
            for (const fileName of matches) {
                const content = fs.readFileSync(path.join(assetsDir, fileName), 'utf8');
                expect(content.length, `Expected ${fileName} to be a lightweight stub`).toBeLessThan(256);
                expect(content).toContain('return null');
            }
        }
    });

    it('isolates Folium host hooks in App.tsx and gates PerfCheckOffer / HifiSignalPathPanel on Android', () => {
        const appSource = fs.readFileSync(path.join(REPO_ROOT, 'src', 'App.tsx'), 'utf8');
        expect(appSource).not.toMatch(/\buseFoliumHostBridge\s*\(/);
        expect(appSource).not.toMatch(/\buseFoliumAnimationIntensity\s*\(/);
        expect(appSource).not.toMatch(/\buseFoliumHostActions\s*\(/);
        expect(appSource).toMatch(/shouldMountFoliumMainWindowHost\(/);
        expect(appSource).toContain('<FoliumMainWindowHost');

        const dialogsSource = fs.readFileSync(path.join(REPO_ROOT, 'src', 'components/app/dialogs/AppDialogs.tsx'), 'utf8');
        expect(dialogsSource).not.toMatch(/^import\s+PerfCheckOffer\s+from\s+/m);
        expect(dialogsSource).toMatch(/lazy\(\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/perfCheck\/PerfCheckOffer['"]\)\)/);
        expect(dialogsSource).toMatch(/!isAndroidRuntime\(\)/);

        const overlaysSource = fs.readFileSync(path.join(REPO_ROOT, 'src', 'components/app/overlays/AppOverlays.tsx'), 'utf8');
        expect(overlaysSource).toMatch(/!isAndroidRuntime\(\)\s*&&\s*<HifiSignalPathPanel\s*\/>/);
    });

    it('configures vite.config.ts to trim HTML entries and omit VitePWA on VITE_ANDROID_APP=true', async () => {
        process.env.VITE_ANDROID_APP = 'true';
        const androidConfig = await viteConfig({
            command: 'build',
            mode: 'production',
            isSsrBuild: false,
            isPreview: false,
        });

        expect(androidConfig.build?.rollupOptions?.input).toEqual({
            main: 'index.html',
        });

        const androidPluginNames = collectPluginNames(androidConfig.plugins);
        expect(androidPluginNames).toContain('folia-android-trim-desktop-modules');
        expect(androidPluginNames).not.toContain('vite-plugin-pwa');
    });

    it('preserves desktop/web HTML entries and VitePWA when VITE_ANDROID_APP is not set', async () => {
        delete process.env.VITE_ANDROID_APP;
        const desktopConfig = await viteConfig({
            command: 'build',
            mode: 'production',
            isSsrBuild: false,
            isPreview: false,
        });

        expect(desktopConfig.build?.rollupOptions?.input).toEqual({
            main: 'index.html',
            stageClient: 'stage-client.html',
            modExport: 'mod-export.html',
        });

        const desktopPluginNames = collectPluginNames(desktopConfig.plugins);
        expect(desktopPluginNames).toContain('vite-plugin-pwa');
    });

    it('keeps Electron/OBS/HiFi hooks and trimmed desktop components out of static value imports in src/App.tsx', () => {
        const appSource = fs.readFileSync(path.join(REPO_ROOT, 'src', 'App.tsx'), 'utf8');

        const forbiddenStaticImportSpecifiers = [
            './hooks/useObsBrowserSourcePublisher',
            './hooks/useLyricApiPublisher',
            './components/app/playback/bridges/useElectronPlaybackBridge',
            './components/app/stage/useStagePlayerSearchBridge',
            './components/app/playback/bridges/useRemoteQueueCommands',
            './components/app/playback/restore/useElectronWindowPlaybackHandoff',
            './hooks/useElectronWindowChrome',
            './hooks/useElectronVideoExportController',
            './hooks/useElectronDisplaySleepBlocker',
            './hooks/useMacWallpaperHitRegions',
            './components/hifi/useHifiPlaybackBridge',
            './components/hifi/useHifiMpris',
            './components/hifi/useHifiMediaSessionKeepAlive',
            './components/hifi/useHifiWebRouteNotice',
            './components/modal/LegacyModelsPrompt',
            './components/ponder/PonderHost',
            './components/app/scratchpad/ScratchpadHost',
            './components/app/PlayerPanel',
            './components/modal/UserGuideModal',
            './components/modal/playback-entry-view/PlaybackEntryViewPrompt',
            './components/app/desktop/DesktopElectronHost',
        ];

        for (const specifier of forbiddenStaticImportSpecifiers) {
            const staticImportRegex = new RegExp(`^import\\s+(?!type\\b)[^\\n]*from\\s+['"]${specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`, 'm');
            expect(appSource, `src/App.tsx must not statically import ${specifier}`).not.toMatch(staticImportRegex);
        }

        expect(appSource).toMatch(/lazy\(\(\)\s*=>\s*import\(['"]\.\/components\/app\/desktop\/DesktopElectronHost['"]\)\)/);
        expect(appSource).toMatch(/shouldMountDesktopElectronHost\(/);
    });
});
