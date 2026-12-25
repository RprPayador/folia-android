import {
    getAndroidNativePlugin,
    isCapacitorNativeAndroid,
    type AndroidExternalUrlLaunchResult,
} from '../androidRuntime';

// src/utils/system/outsideLink.ts
// Opening a page outside the app, the one place that knows how: the desktop app hands the address
// to the system browser (a plain link would load it inside the app's own window), the native Android
// shell routes HTTPS links via a package-locked real browser, and the web build opens a new tab.

/** Whether an outside address has to be handed to the desktop app instead of followed. */
export const opensThroughDesktopApp = (): boolean => Boolean(window.electron?.openExternalUrl);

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
    if (window.electron?.openExternalUrl) {
        await window.electron.openExternalUrl(url);
        return;
    }
    const androidPlugin = getAndroidNativePlugin();
    if (androidPlugin?.openExternalUrl && /^https:\/\//i.test(url)) {
        try {
            await androidPlugin.openExternalUrl({ url });
            return;
        } catch (error) {
            console.warn('[OutsideLink] Native Android openExternalUrl failed, falling back to window.open', error);
        }
    }
    window.open(url, '_blank', 'noopener,noreferrer');
};
