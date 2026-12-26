import {
    getAndroidNativePlugin,
    getElectronBridge,
    hasElectronMethod,
    isCapacitorNativeAndroid,
} from '../../platform/runtime';
import { normalizeAndroidBridgeError } from '../androidBridgeError';
import type { AndroidExternalUrlLaunchResult } from '../androidRuntime';
import { copyText } from './clipboard';

// src/utils/system/outsideLink.ts
// Opening a page outside the app, the one place that knows how: the desktop app hands the address
// to the system browser (a plain link would load it inside the app's own window), the native Android
// shell routes HTTPS links via a package-locked real browser, and the web build opens a new tab.

/** Browser-side event emitted when an Android external browser link fails to launch and falls back. */
export const OUTSIDE_LINK_FAILURE_EVENT = 'folia-outside-link-failure';

export interface OutsideLinkFailureDetail {
    url: string;
    errorCode: string;
    copied: boolean;
}

const dispatchOutsideLinkFailure = (detail: OutsideLinkFailureDetail): void => {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
        return;
    }
    if (typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent<OutsideLinkFailureDetail>(OUTSIDE_LINK_FAILURE_EVENT, { detail }));
    }
};

const handleAndroidOutsideLinkFailure = async (url: string, errorCode: string): Promise<OutsideLinkFailureDetail> => {
    let copied = false;
    try {
        await copyText(url, { label: 'Folia' });
        copied = true;
    } catch (copyError) {
        console.warn('[OutsideLink] Failed to copy fallback external URL to clipboard', copyError);
    }
    const detail: OutsideLinkFailureDetail = {
        url,
        errorCode,
        copied,
    };
    dispatchOutsideLinkFailure(detail);
    return detail;
};

const createOutsideLinkError = (errorCode: string, detail?: string): Error & { code: string } => {
    const suffix = detail ? `: ${detail}` : '';
    const err = new Error(`Failed to open external URL (${errorCode})${suffix}`) as Error & { code: string };
    err.code = errorCode;
    return err;
};

/** Whether an outside address has to be handed to the desktop app instead of followed. */
export const opensThroughDesktopApp = (): boolean => hasElectronMethod('openExternalUrl');

/**
 * Whether an outside address should be intercepted and routed through a native host shell
 * (Electron desktop shell or Capacitor native Android package-locked browser launcher).
 */
export const opensThroughNativeHost = (): boolean => (
    opensThroughDesktopApp()
    || (isCapacitorNativeAndroid() && Boolean(getAndroidNativePlugin()?.openExternalUrl))
);

/**
 * Opens an HTTPS URL in a package-locked Android real browser (or a new browser tab in web preview)
 * and returns structured launch details including `no_browser_available` when no browser is available.
 */
export const openAndroidExternalBrowserUrl = async (url: string): Promise<AndroidExternalUrlLaunchResult> => {
    const clean = url.trim();
    if (!/^https:\/\//i.test(clean)) {
        return {
            launched: false,
            mode: 'none',
            browserPackage: null,
            errorCode: 'invalid_url',
            url: clean || null,
        };
    }
    const androidPlugin = getAndroidNativePlugin();
    if (isCapacitorNativeAndroid() && androidPlugin?.openExternalUrl) {
        try {
            const result = await androidPlugin.openExternalUrl({ url: clean });
            if (result && typeof result === 'object' && 'launched' in result) {
                return {
                    launched: result.launched,
                    mode: result.mode,
                    browserPackage: result.browserPackage ?? null,
                    errorCode: result.errorCode ?? null,
                    url: result.url ?? clean,
                };
            }
            return {
                launched: true,
                url: clean,
            };
        } catch (error) {
            const normalized = normalizeAndroidBridgeError(error, 'Failed to open external browser');
            console.warn('[OutsideLink] Native Android openExternalUrl threw an error', normalized.message);
            return {
                launched: false,
                mode: 'none',
                browserPackage: null,
                errorCode: 'launch_failed',
                url: clean,
            };
        }
    }
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(clean, '_blank', 'noopener,noreferrer');
        return {
            launched: true,
            url: clean,
        };
    }
    return {
        launched: false,
        mode: 'none',
        browserPackage: null,
        errorCode: 'no_browser_available',
        url: clean,
    };
};

/**
 * Opens `url` outside the app. For a button or a row; text that is a link uses the settings kit's Link.
 * The promise ends when the host shell has taken the address (at once in the web build) and
 * rejects when the host shell could not take it: a place that tells of that waits for it or catches it.
 */
export const openOutsideLink = async (url: string): Promise<void> => {
    const clean = url.trim();
    const electron = getElectronBridge();
    if (electron?.openExternalUrl) {
        await electron.openExternalUrl(clean);
        return;
    }
    const androidPlugin = getAndroidNativePlugin();
    if (isCapacitorNativeAndroid() && androidPlugin?.openExternalUrl) {
        if (!/^https:\/\//i.test(clean)) {
            throw createOutsideLinkError('invalid_url');
        }
        let result: AndroidExternalUrlLaunchResult | undefined;
        try {
            result = await androidPlugin.openExternalUrl({ url: clean });
        } catch (error) {
            const normalized = normalizeAndroidBridgeError(error, 'Native Android openExternalUrl failed');
            console.warn('[OutsideLink] Native Android openExternalUrl failed', normalized.message);
            await handleAndroidOutsideLinkFailure(clean, 'launch_failed');
            throw createOutsideLinkError('launch_failed', normalized.message);
        }
        if (result && typeof result === 'object' && 'launched' in result && !result.launched) {
            const fallbackUrl = result.url?.trim() || clean;
            const errorCode = result.errorCode?.trim() || 'no_browser_available';
            console.warn('[OutsideLink] Native Android openExternalUrl did not launch', {
                errorCode,
                mode: result.mode ?? 'none',
            });
            await handleAndroidOutsideLinkFailure(fallbackUrl, errorCode);
            throw createOutsideLinkError(errorCode);
        }
        return;
    }
    window.open(clean, '_blank', 'noopener,noreferrer');
};
