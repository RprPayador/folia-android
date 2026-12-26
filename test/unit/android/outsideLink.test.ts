// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Link } from '@/components/modal/settings/kit/Link';
import { ReadmeView } from '@/mods/market/ReadmeView';
import { FeedbackLine } from '@/mods/market/ModDetailPane';
import { launchOfficialSourceApp } from '@/components/android/androidSourceAuthHelpers';
import { testAndroidAiConnection } from '@/services/androidAiClient';
import {
    createAndroidSourceProxyClient,
    requestAndroidSourceProxy,
} from '@/services/androidSourceProxy';
import { normalizeAndroidBridgeError } from '@/utils/androidBridgeError';
import {
    openOutsideLink,
    opensThroughDesktopApp,
    opensThroughNativeHost,
} from '@/utils/system/outsideLink';

// Verifies cross-host outside link interception on native Android, URL trimming & error propagation,
// and unified native Promise rejection normalization across Android bridge modules.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalCapacitor = (window as unknown as { Capacitor?: unknown }).Capacitor;
const originalElectron = (window as unknown as { electron?: unknown }).electron;

const installAndroidPlugin = (plugin: Record<string, unknown>, isNative = true) => {
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
        isNativePlatform: () => isNative,
        getPlatform: () => 'android',
        Plugins: {
            FoliaAndroid: plugin,
        },
    };
};

describe('Android outsideLink cross-host routing & UI link interception', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        (window as unknown as { Capacitor?: unknown }).Capacitor = undefined;
        (window as unknown as { electron?: unknown }).electron = undefined;
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        (window as unknown as { Capacitor?: unknown }).Capacitor = originalCapacitor;
        (window as unknown as { electron?: unknown }).electron = originalElectron;
        vi.restoreAllMocks();
    });

    it('trims URL whitespace and rejects with errorCode when native Android returns launched=false without window.open fallback', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
        const openExternalUrl = vi.fn(async () => ({
            launched: false,
            mode: 'none' as const,
            browserPackage: null,
            errorCode: 'no_browser_available',
            url: 'https://example.com',
        }));
        installAndroidPlugin({ openExternalUrl });

        await expect(openOutsideLink('  https://example.com  ')).rejects.toThrow(/no_browser_available/);

        expect(openExternalUrl).toHaveBeenCalledWith({ url: 'https://example.com' });
        expect(openSpy).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalled();
    });

    it('returns accurate host detection across Electron, native Android, and Web', () => {
        expect(opensThroughDesktopApp()).toBe(false);
        expect(opensThroughNativeHost()).toBe(false);

        (window as unknown as { electron?: unknown }).electron = {
            openExternalUrl: vi.fn(async () => true),
        };
        expect(opensThroughDesktopApp()).toBe(true);
        expect(opensThroughNativeHost()).toBe(true);

        (window as unknown as { electron?: unknown }).electron = undefined;
        installAndroidPlugin({ openExternalUrl: vi.fn() }, true);
        expect(opensThroughDesktopApp()).toBe(false);
        expect(opensThroughNativeHost()).toBe(true);

        installAndroidPlugin({ openExternalUrl: vi.fn() }, false);
        expect(opensThroughNativeHost()).toBe(false);
    });

    it('intercepts settings kit <Link>, Mod <ReadmeView>, and Mod <FeedbackLine> clicks on native Android', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const openExternalUrl = vi.fn(async ({ url }: { url: string }) => {
            if (url.includes('fail')) {
                return {
                    launched: false,
                    mode: 'none' as const,
                    browserPackage: null,
                    errorCode: 'no_browser_available',
                    url,
                };
            }
            return {
                launched: true,
                mode: 'custom_tabs' as const,
                browserPackage: 'com.android.chrome',
                errorCode: null,
                url,
            };
        });
        installAndroidPlugin({ openExternalUrl });

        await act(async () => {
            root.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement(Link, { href: 'https://folia.example/docs', children: 'Docs' }),
                    React.createElement(ReadmeView, {
                        text: 'See [Homepage](https://folia.example/mod-home) for details.',
                        base: null,
                        imageOrigin: null,
                    }),
                    React.createElement(FeedbackLine, {
                        url: 'https://folia.example/fail-issue',
                        owner: 'author',
                    }),
                ),
            );
        });

        const anchors = Array.from(container.querySelectorAll('a'));
        expect(anchors).toHaveLength(3);

        for (const anchor of anchors) {
            const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
            await act(async () => {
                anchor.dispatchEvent(clickEvent);
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(clickEvent.defaultPrevented).toBe(true);
        }

        expect(openExternalUrl).toHaveBeenCalledWith({ url: 'https://folia.example/docs' });
        expect(openExternalUrl).toHaveBeenCalledWith({ url: 'https://folia.example/mod-home' });
        expect(openExternalUrl).toHaveBeenCalledWith({ url: 'https://folia.example/fail-issue' });
        // Failed FeedbackLine click is caught internally without causing an unhandled rejection.
        expect(warnSpy).toHaveBeenCalled();
    });
});

describe('Android bridge module native Promise rejection normalization', () => {
    afterEach(() => {
        (window as unknown as { Capacitor?: unknown }).Capacitor = originalCapacitor;
        vi.restoreAllMocks();
    });

    it('normalizes Error instances, Capacitor plain objects, strings, and unknown payloads', () => {
        expect(normalizeAndroidBridgeError(new Error('executor shut down'))).toEqual({
            code: null,
            message: 'executor shut down',
        });
        expect(normalizeAndroidBridgeError({ code: 'UNAVAILABLE', message: 'Plugin destroyed' })).toEqual({
            code: 'UNAVAILABLE',
            message: 'Plugin destroyed',
        });
        expect(normalizeAndroidBridgeError('  socket closed  ')).toEqual({
            code: null,
            message: 'socket closed',
        });
        expect(normalizeAndroidBridgeError(null, 'fallback msg')).toEqual({
            code: null,
            message: 'fallback msg',
        });
    });

    it('returns structured failure from requestAndroidSourceProxy when native plugin rejects', async () => {
        installAndroidPlugin({
            sourceHttpRequest: vi.fn(async () => {
                throw { code: 'PLUGIN_DESTROYED', message: 'Plugin is shutting down' };
            }),
        });

        const res = await requestAndroidSourceProxy({
            sourceId: 'soundcloud',
            method: 'GET',
            url: 'https://api-v2.soundcloud.com/me',
        });

        expect(res.ok).toBe(false);
        expect(res.status).toBe(0);
        expect(res.statusText).toBe('');
        expect(res.bodyText).toBe('');
        expect(res.errorCode).toBe('native_bridge_error');
        expect(res.errorMessage).toBe('Plugin is shutting down');
        expect(res.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('returns structured failed login result from openWebLogin when native plugin rejects', async () => {
        installAndroidPlugin({
            openSourceWebLogin: vi.fn(async () => {
                throw new Error('Activity unavailable');
            }),
        });

        const client = createAndroidSourceProxyClient('bandcamp');
        const res = await client.openWebLogin('https://bandcamp.com/login');

        expect(res).toEqual({
            sourceId: 'bandcamp',
            status: 'failed',
            hasCookie: false,
            updatedAt: null,
            errorCode: 'native_bridge_error',
            errorMessage: 'Activity unavailable',
        });
    });

    it('normalizes native aiHttpRequest rejection and redacts draftApiKey from error message', async () => {
        const draftSecret = 'sk-test-super-secret-key-99999';
        installAndroidPlugin({
            aiHttpRequest: vi.fn(async () => {
                throw new Error(`Native request failed with key ${draftSecret} in header`);
            }),
        });

        const result = await testAndroidAiConnection({
            provider: 'openai',
            apiUrl: 'https://api.openai.com/v1',
            model: 'gpt-4o-mini',
            apiKey: draftSecret,
        });

        expect(result.ok).toBe(false);
        expect(result.errorKind).toBe('network');
        expect(result.error).toContain('[REDACTED]');
        expect(result.error).not.toContain(draftSecret);
    });

    it('returns structured non-launched result from launchOfficialSourceApp when native plugin rejects', async () => {
        installAndroidPlugin({
            openOfficialSourceApp: vi.fn(async () => {
                throw new Error('startActivity failed');
            }),
        });

        const res = await launchOfficialSourceApp('soundcloud');
        expect(res).toEqual({
            launched: false,
            installed: false,
            packageName: '',
        });
    });
});
