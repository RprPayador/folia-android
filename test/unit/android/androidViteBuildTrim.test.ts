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
