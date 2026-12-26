// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderStartupRecoveryView, runStartupStep } from '../../../src/utils/startupRecovery';
import { RootErrorBoundary } from '../../../src/components/RootErrorBoundary';

// test/unit/startup/startupResilience.test.ts
// 验证冷启动步骤异常隔离、入口 bootstrap 加载失败兜底视图、根级错误边界与启动遮罩关闭行为。

const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
};

describe('startup resilience and recovery boundaries', () => {
    beforeEach(() => {
        document.body.innerHTML = '<div id="app-splash"></div><div id="root"></div>';
    });

    afterEach(() => {
        vi.doUnmock('../../../src/bootstrap');
        vi.restoreAllMocks();
        vi.resetModules();
        document.body.innerHTML = '';
    });

    it('isolates failing startup steps and logs the step label', () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const failure = new Error('boom');

        const ok = runStartupStep('Bootstrap', 'installUiZoom', () => {
            throw failure;
        });

        expect(ok).toBe(false);
        expect(errorSpy).toHaveBeenCalledWith('[Bootstrap] Startup step "installUiZoom" failed:', failure);
    });

    it('hides #app-splash and renders a Chinese recovery view with reload action', () => {
        const onReload = vi.fn();
        renderStartupRecoveryView(new Error('module load failed'), { onReload });

        const splash = document.getElementById('app-splash');
        expect(splash?.classList.contains('is-hiding')).toBe(true);

        const root = document.getElementById('root');
        expect(root?.textContent).toContain('应用启动失败');
        expect(root?.textContent).toContain('module load failed');

        const reloadButton = root?.querySelector('button');
        expect(reloadButton?.textContent).toBe('重新加载');
        reloadButton?.click();
        expect(onReload).toHaveBeenCalledTimes(1);
    });

    it('renders recovery view and hides splash when RootErrorBoundary catches a first-frame render error', () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const onReload = vi.fn();
        const BrokenRoot: React.FC = () => {
            throw new Error('first frame crash');
        };

        const container = document.getElementById('root');
        expect(container).not.toBeNull();
        const root = createRoot(container as HTMLElement);

        act(() => {
            root.render(
                React.createElement(
                    RootErrorBoundary,
                    {
                        onReload,
                        children: React.createElement(BrokenRoot),
                    },
                ),
            );
        });

        expect(document.getElementById('app-splash')?.classList.contains('is-hiding')).toBe(true);
        expect(container?.textContent).toContain('应用界面渲染异常');
        expect(container?.textContent).toContain('first frame crash');
        const reloadButton = container?.querySelector('button');
        expect(reloadButton?.textContent).toBe('重新加载');
        reloadButton?.click();
        expect(onReload).toHaveBeenCalledTimes(1);
        expect(errorSpy).toHaveBeenCalled();

        act(() => {
            root.unmount();
        });
    });

    it('hides splash and renders recovery UI when src/index.tsx fails to load ./bootstrap', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const bootstrapError = new Error('chunk evaluation failed');

        vi.doMock('../../../src/utils/consoleLogBuffer', () => ({ installConsoleLogCapture: vi.fn(() => { throw new Error('console hook failed'); }) }));
        vi.doMock('../../../src/services/debug/debugModule', () => ({ installDebugModule: vi.fn() }));
        vi.doMock('../../../src/services/debug/memorySamples', () => ({ installMemorySampleFeed: vi.fn() }));
        vi.doMock('../../../src/utils/frameRateLimiter', () => ({ installGlobalVisualizerFrameRateLimiter: vi.fn() }));
        vi.doMock('../../../src/utils/appSurface', () => ({ isPerfCheckSurface: false }));
        vi.doMock('../../../src/bootstrap', () => {
            throw bootstrapError;
        });

        await import('../../../src/index');
        await flushMicrotasks();

        expect(document.getElementById('app-splash')?.classList.contains('is-hiding')).toBe(true);
        expect(document.getElementById('root')?.textContent).toContain('应用启动失败');
        expect(document.getElementById('root')?.querySelector('button')?.textContent).toBe('重新加载');
        expect(errorSpy).toHaveBeenCalledWith('[Startup] Startup step "installConsoleLogCapture" failed:', expect.any(Error));
        expect(errorSpy).toHaveBeenCalledWith('[Startup] Failed to load bootstrap module:', expect.any(Error));
        const bootstrapErrorCall = errorSpy.mock.calls.find(
            call => call[0] === '[Startup] Failed to load bootstrap module:',
        );
        const loggedError = bootstrapErrorCall?.[1] as Error & { cause?: unknown };
        expect(loggedError === bootstrapError || loggedError?.cause === bootstrapError).toBe(true);
    });

    it('continues to call renderApp() when sync bootstrap steps and initializeLocalCoverRuntime throw', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const renderMock = vi.fn();

        vi.doMock('react-dom/client', () => ({
            default: {
                createRoot: vi.fn(() => ({ render: renderMock })),
            },
        }));
        vi.doMock('../../../src/i18n/config', () => ({}));
        vi.doMock('../../../src/index.css', () => ({}));
        vi.doMock('../../../src/App', () => ({ default: () => null }));
        vi.doMock('../../../src/components/AppSplashGate', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
        vi.doMock('../../../src/components/MotionConfigRoot', () => ({ MotionConfigRoot: ({ children }: { children: React.ReactNode }) => children }));
        vi.doMock('../../../src/components/remote/RemoteControlApp', () => ({ default: () => null }));
        vi.doMock('../../../src/components/obs/ObsBrowserSourceApp', () => ({ default: () => null }));
        vi.doMock('../../../src/components/obs/ObsNowPlayingSourceApp', () => ({ default: () => null }));
        vi.doMock('../../../src/components/obs/ObsPlayerCapSourceApp', () => ({ default: () => null }));
        vi.doMock('../../../src/stores/useMotionSettingsStore', () => ({}));
        vi.doMock('../../../src/utils/nativeDragGuard', () => ({
            installNativeDragGuard: vi.fn(() => { throw new Error('drag guard failed'); }),
        }));
        vi.doMock('../../../src/library/app/installLibrarySuiteChromeCommands', () => ({
            installLibrarySuiteChromeCommands: vi.fn(() => { throw new Error('chrome commands failed'); }),
        }));
        vi.doMock('../../../src/services/onlineMusic/web', () => ({
            registerWebSources: vi.fn(() => { throw new Error('web sources failed'); }),
        }));
        vi.doMock('../../../src/components/command-palette/providerSearchCommandsInstaller', () => ({
            installProviderSearchCommands: vi.fn(),
        }));
        vi.doMock('../../../src/components/command-palette/sourceSwitchCommandsInstaller', () => ({
            installSourceSwitchCommands: vi.fn(),
        }));
        vi.doMock('../../../src/components/command-palette/songNoteTagCommandsInstaller', () => ({
            installSongNoteTagCommands: vi.fn(),
        }));
        vi.doMock('../../../src/services/uiZoomRuntime', () => ({
            installUiZoom: vi.fn(() => { throw new Error('zoom failed'); }),
        }));
        vi.doMock('../../../src/components/visualizer/prewarmVisualizers', () => ({
            prewarmSavedVisualizer: vi.fn(() => { throw new Error('prewarm failed'); }),
            prewarmVisualizersWhenIdle: vi.fn(),
        }));
        vi.doMock('../../../src/mods/ipc', () => ({ isModsBridgeAvailable: () => false }));
        vi.doMock('../../../src/components/app/home/foliumHomePageDismissal', () => ({
            installFoliumHomePageDismissal: vi.fn(),
        }));
        vi.doMock('../../../src/mods/runtime/mainWindowStart', () => ({
            noteFoliumFirstScreenMounted: vi.fn(),
            startFoliumForMainWindow: vi.fn(async () => {}),
        }));
        vi.doMock('../../../src/services/navidromeServerPreset', () => ({
            bootNavidromeServerPreset: vi.fn(async () => 'skipped'),
        }));
        vi.doMock('../../../src/services/navidromeService', () => ({
            isNavidromeEnabled: vi.fn(() => false),
        }));
        vi.doMock('../../../src/stores/useLibraryStore', () => ({
            setNavidromeEnabledState: vi.fn(),
        }));
        vi.doMock('../../../src/services/localCoverRuntime', () => ({
            initializeLocalCoverRuntime: vi.fn(() => { throw new Error('cover runtime failed'); }),
        }));
        vi.doMock('../../../src/utils/appSurface', () => ({
            isMainAppSurface: true,
            isObsBrowserSourceSurface: false,
            isPerfCheckSurface: false,
            isRemoteControlSurface: false,
            obsSourceKind: null,
        }));

        await import('../../../src/bootstrap');
        await flushMicrotasks();

        expect(renderMock).toHaveBeenCalledTimes(1);
        expect(errorSpy).toHaveBeenCalledWith('[Bootstrap] Startup step "installNativeDragGuard" failed:', expect.any(Error));
        expect(errorSpy).toHaveBeenCalledWith('[Bootstrap] Startup step "installLibrarySuiteChromeCommands" failed:', expect.any(Error));
        expect(errorSpy).toHaveBeenCalledWith('[Bootstrap] Startup step "registerWebSources" failed:', expect.any(Error));
        expect(errorSpy).toHaveBeenCalledWith('[Bootstrap] Startup step "installUiZoom" failed:', expect.any(Error));
        expect(errorSpy).toHaveBeenCalledWith('[Bootstrap] Startup step "prewarmSavedVisualizer" failed:', expect.any(Error));
        expect(errorSpy).toHaveBeenCalledWith('[Bootstrap] Startup step "initializeLocalCoverRuntime" failed:', expect.any(Error));
    });
});
