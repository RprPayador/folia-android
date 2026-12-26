import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    OUTSIDE_LINK_FAILURE_EVENT,
    openAndroidExternalBrowserUrl,
    openOutsideLink,
    opensThroughDesktopApp,
    opensThroughNativeHost,
    type OutsideLinkFailureDetail,
} from '../../../src/utils/system/outsideLink';

// test/unit/system/outsideLink.test.ts
// The branching of the one way out of the app that nobody sees by using it: which of the two ways
// an address takes, what a place that waits for it is told when the desktop app fails, and the
// Android fallback when native browser launch returns { launched: false } or throws.

const ADDRESS = 'https://example.com/page';

interface StubAndroidPlugin {
    openExternalUrl?: (options: { url: string }) => Promise<{
        launched: boolean;
        mode?: 'custom_tabs' | 'browser_action_view' | 'none';
        browserPackage?: string | null;
        errorCode?: string | null;
        url?: string | null;
    }>;
    writeClipboardText?: (options: { text: string; label?: string; sensitive?: boolean }) => Promise<void>;
}

const withWindow = (
    electron?: { openExternalUrl: (url: string) => Promise<boolean> },
    options?: {
        androidPlugin?: StubAndroidPlugin;
        nativeAndroid?: boolean;
        dispatchEvent?: (event: Event) => boolean;
    },
) => {
    const open = vi.fn();
    const dispatchEvent = options?.dispatchEvent ?? vi.fn(() => true);
    const Capacitor = options?.androidPlugin
        ? {
            isNativePlatform: () => options.nativeAndroid ?? true,
            getPlatform: () => 'android',
            Plugins: {
                FoliaAndroid: options.androidPlugin,
            },
        }
        : undefined;
    vi.stubGlobal('window', {
        electron,
        open,
        dispatchEvent,
        Capacitor,
        isSecureContext: false,
    });
    return { open, dispatchEvent };
};

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('openOutsideLink', () => {
    it('hands the address to the desktop app where there is one, and opens no tab', async () => {
        const openExternalUrl = vi.fn(async () => true);
        const { open } = withWindow({ openExternalUrl });
        expect(opensThroughDesktopApp()).toBe(true);
        await openOutsideLink(ADDRESS);
        expect(openExternalUrl).toHaveBeenCalledWith(ADDRESS);
        expect(open).not.toHaveBeenCalled();
    });

    it('opens a new tab that cannot reach the app where there is no desktop app', async () => {
        const { open } = withWindow();
        expect(opensThroughDesktopApp()).toBe(false);
        await openOutsideLink(ADDRESS);
        expect(open).toHaveBeenCalledWith(ADDRESS, '_blank', 'noopener,noreferrer');
    });

    it('rejects when the desktop app could not take the address, and falls back to no tab', async () => {
        const { open } = withWindow({ openExternalUrl: () => Promise.reject(new Error('refused')) });
        await expect(openOutsideLink(ADDRESS)).rejects.toThrow('refused');
        expect(open).not.toHaveBeenCalled();
    });

    it('resolves cleanly on Android when native openExternalUrl returns { launched: true }', async () => {
        const openExternalUrl = vi.fn(async () => ({
            launched: true,
            mode: 'custom_tabs' as const,
            browserPackage: 'com.android.chrome',
            errorCode: null,
            url: ADDRESS,
        }));
        const writeClipboardText = vi.fn(async () => undefined);
        const { open, dispatchEvent } = withWindow(undefined, {
            androidPlugin: { openExternalUrl, writeClipboardText },
        });

        await openOutsideLink(ADDRESS);

        expect(openExternalUrl).toHaveBeenCalledWith({ url: ADDRESS });
        expect(writeClipboardText).not.toHaveBeenCalled();
        expect(dispatchEvent).not.toHaveBeenCalled();
        expect(open).not.toHaveBeenCalled();
    });

    it('copies link and dispatches failure event when Android openExternalUrl returns { launched: false }', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const openExternalUrl = vi.fn(async () => ({
            launched: false,
            mode: 'none' as const,
            browserPackage: null,
            errorCode: 'no_browser_available',
            url: ADDRESS,
        }));
        const writeClipboardText = vi.fn(async () => undefined);
        const dispatched: CustomEvent<OutsideLinkFailureDetail>[] = [];
        const { open } = withWindow(undefined, {
            androidPlugin: { openExternalUrl, writeClipboardText },
            dispatchEvent: (event) => {
                dispatched.push(event as CustomEvent<OutsideLinkFailureDetail>);
                return true;
            },
        });

        await expect(openOutsideLink(`  ${ADDRESS}  `)).rejects.toThrow(/no_browser_available/);

        expect(openExternalUrl).toHaveBeenCalledWith({ url: ADDRESS });
        expect(writeClipboardText).toHaveBeenCalledWith({
            text: ADDRESS,
            label: 'Folia',
        });
        expect(open).not.toHaveBeenCalled();
        expect(dispatched).toHaveLength(1);
        expect(dispatched[0]?.type).toBe(OUTSIDE_LINK_FAILURE_EVENT);
        expect(dispatched[0]?.detail).toEqual({
            url: ADDRESS,
            errorCode: 'no_browser_available',
            copied: true,
        });
        expect(warnSpy).toHaveBeenCalled();
    });

    it('still dispatches failure event with copied=false and rejects when fallback clipboard copy fails', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const openExternalUrl = vi.fn(async () => ({
            launched: false,
            mode: 'none' as const,
            browserPackage: null,
            errorCode: 'no_browser_available',
            url: ADDRESS,
        }));
        const writeClipboardText = vi.fn(async () => {
            throw new Error('clipboard denied');
        });
        const dispatched: CustomEvent<OutsideLinkFailureDetail>[] = [];
        const { open } = withWindow(undefined, {
            androidPlugin: { openExternalUrl, writeClipboardText },
            dispatchEvent: (event) => {
                dispatched.push(event as CustomEvent<OutsideLinkFailureDetail>);
                return true;
            },
        });

        await expect(openOutsideLink(ADDRESS)).rejects.toThrow(/no_browser_available/);

        expect(open).not.toHaveBeenCalled();
        expect(dispatched).toHaveLength(1);
        expect(dispatched[0]?.detail).toEqual({
            url: ADDRESS,
            errorCode: 'no_browser_available',
            copied: false,
        });
        expect(warnSpy).toHaveBeenCalled();
    });

    it('falls back to clipboard copy, dispatches failure event, and rejects when Android openExternalUrl throws', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const openExternalUrl = vi.fn(async () => {
            throw new Error('bridge crashed');
        });
        const writeClipboardText = vi.fn(async () => undefined);
        const dispatched: CustomEvent<OutsideLinkFailureDetail>[] = [];
        const { open } = withWindow(undefined, {
            androidPlugin: { openExternalUrl, writeClipboardText },
            dispatchEvent: (event) => {
                dispatched.push(event as CustomEvent<OutsideLinkFailureDetail>);
                return true;
            },
        });

        await expect(openOutsideLink(ADDRESS)).rejects.toThrow(/launch_failed/);

        expect(writeClipboardText).toHaveBeenCalledWith({
            text: ADDRESS,
            label: 'Folia',
        });
        expect(open).not.toHaveBeenCalled();
        expect(dispatched).toHaveLength(1);
        expect(dispatched[0]?.detail).toEqual({
            url: ADDRESS,
            errorCode: 'launch_failed',
            copied: true,
        });
        expect(warnSpy).toHaveBeenCalled();
    });

    it('rejects non-HTTPS URLs on native Android without falling back to window.open', async () => {
        const openExternalUrl = vi.fn();
        const { open } = withWindow(undefined, {
            androidPlugin: { openExternalUrl },
            nativeAndroid: true,
        });

        await expect(openOutsideLink('  http://example.com/page  ')).rejects.toThrow(/invalid_url/);
        expect(openExternalUrl).not.toHaveBeenCalled();
        expect(open).not.toHaveBeenCalled();
    });

    it('detects native host across Electron, Capacitor Android, and Web environments', () => {
        withWindow({ openExternalUrl: vi.fn(async () => true) });
        expect(opensThroughNativeHost()).toBe(true);

        withWindow(undefined, {
            androidPlugin: { openExternalUrl: vi.fn() },
            nativeAndroid: true,
        });
        expect(opensThroughDesktopApp()).toBe(false);
        expect(opensThroughNativeHost()).toBe(true);

        withWindow();
        expect(opensThroughNativeHost()).toBe(false);
    });
});

describe('openAndroidExternalBrowserUrl', () => {
    it('returns invalid_url for non-HTTPS URLs', async () => {
        withWindow();
        const result = await openAndroidExternalBrowserUrl('http://example.com/page');
        expect(result).toEqual({
            launched: false,
            mode: 'none',
            browserPackage: null,
            errorCode: 'invalid_url',
            url: 'http://example.com/page',
        });
    });

    it('returns structured result when native Android plugin returns { launched: true }', async () => {
        const openExternalUrl = vi.fn(async () => ({
            launched: true,
            mode: 'browser_action_view' as const,
            browserPackage: 'org.mozilla.firefox',
            errorCode: null,
            url: ADDRESS,
        }));
        withWindow(undefined, { androidPlugin: { openExternalUrl }, nativeAndroid: true });

        const result = await openAndroidExternalBrowserUrl(ADDRESS);
        expect(result).toEqual({
            launched: true,
            mode: 'browser_action_view',
            browserPackage: 'org.mozilla.firefox',
            errorCode: null,
            url: ADDRESS,
        });
    });

    it('returns structured failure when native Android plugin returns { launched: false }', async () => {
        const openExternalUrl = vi.fn(async () => ({
            launched: false,
            mode: 'none' as const,
            browserPackage: null,
            errorCode: 'no_browser_available',
            url: ADDRESS,
        }));
        withWindow(undefined, { androidPlugin: { openExternalUrl }, nativeAndroid: true });

        const result = await openAndroidExternalBrowserUrl(ADDRESS);
        expect(result).toEqual({
            launched: false,
            mode: 'none',
            browserPackage: null,
            errorCode: 'no_browser_available',
            url: ADDRESS,
        });
    });

    it('returns launch_failed instead of throwing when native Android plugin rejects', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const openExternalUrl = vi.fn(async () => {
            throw new Error('native boom');
        });
        withWindow(undefined, { androidPlugin: { openExternalUrl }, nativeAndroid: true });

        const result = await openAndroidExternalBrowserUrl(ADDRESS);
        expect(result).toEqual({
            launched: false,
            mode: 'none',
            browserPackage: null,
            errorCode: 'launch_failed',
            url: ADDRESS,
        });
        expect(warnSpy).toHaveBeenCalled();
    });
});
