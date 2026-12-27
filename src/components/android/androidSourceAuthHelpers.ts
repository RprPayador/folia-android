import type { AccountReadOutcome } from '../../services/onlineMusic/account/accountRead';
import type { OnlineProviderId } from '../../types/onlineMusic';
import {
    getAndroidNativePlugin,
    isCapacitorNativeAndroid,
    type AndroidExternalUrlLaunchResult,
    type AndroidOfficialAppLaunchResult,
    type AndroidSourceExternalAppsMap,
} from '../../utils/androidRuntime';
import { openAndroidExternalBrowserUrl } from '../../utils/system/outsideLink';

// Helpers for Android streaming source external browser login, official companion app detection,
// and whitelisted verification link / clipboard recognition.

interface SourceExternalLoginSpec {
    loginUrl: string;
    exactHosts: readonly string[];
    hostSuffixes: readonly string[];
    supportsVerificationLink: boolean;
}

const SOURCE_EXTERNAL_SPECS: Readonly<Record<string, SourceExternalLoginSpec>> = {
    bandcamp: {
        loginUrl: 'https://bandcamp.com/login',
        exactHosts: ['bandcamp.com'],
        hostSuffixes: ['.bandcamp.com'],
        supportsVerificationLink: true,
    },
    soundcloud: {
        loginUrl: 'https://soundcloud.com/signin',
        exactHosts: ['soundcloud.com'],
        hostSuffixes: ['.soundcloud.com'],
        supportsVerificationLink: true,
    },
};

const HTTPS_URL_PATTERN = /https:\/\/[^\s<>"')\]}]+/gi;

/** True only when `omni.readAccount` verified the signed-in account and playlists (`'read'`). */
export const isAccountReadVerified = (outcome: AccountReadOutcome): boolean => outcome === 'read';

/** Returns the external browser login URL for a streaming source, or null when unsupported. */
export const getExternalSourceLoginUrl = (providerId: OnlineProviderId): string | null => (
    SOURCE_EXTERNAL_SPECS[providerId]?.loginUrl ?? null
);

/** True when a source uses email/web verification links that can be opened directly inside Folia's WebView. */
export const supportsSourceVerificationLink = (providerId: OnlineProviderId): boolean => (
    Boolean(SOURCE_EXTERNAL_SPECS[providerId]?.supportsVerificationLink)
);

/** Validates whether `rawUrl` is an HTTPS URL belonging to `providerId`'s authenticated domain. */
export const isWhitelistedVerificationUrl = (providerId: OnlineProviderId, rawUrl: string): boolean => {
    const spec = SOURCE_EXTERNAL_SPECS[providerId];
    if (!spec || !spec.supportsVerificationLink) return false;
    try {
        const parsed = new URL(rawUrl.trim());
        if (parsed.protocol !== 'https:') return false;
        const host = parsed.hostname.toLowerCase();
        return spec.exactHosts.includes(host) || spec.hostSuffixes.some(suffix => host.endsWith(suffix));
    } catch {
        return false;
    }
};

/**
 * Extracts the first whitelisted HTTPS verification URL for `providerId` from arbitrary clipboard or email text.
 * Rejects non-HTTPS URLs, lookalike domains, and CDN asset URLs.
 */
export const extractSourceVerificationUrl = (rawText: string, providerId: OnlineProviderId): string | null => {
    const text = rawText.trim();
    if (!text) return null;
    const matches = text.match(HTTPS_URL_PATTERN);
    if (!matches) return null;
    for (const candidate of matches) {
        const cleaned = candidate.replace(/[.,;)\]>'"]+$/, '');
        if (isWhitelistedVerificationUrl(providerId, cleaned)) {
            return cleaned;
        }
    }
    return null;
};

export type ClipboardAuthRecognition =
    | { kind: 'verification-url'; url: string }
    | { kind: 'cookie'; cookie: string }
    | { kind: 'none' };

/** Classifies clipboard text into a whitelisted verification link, a candidate cookie string, or unrecognized text. */
export const recognizeClipboardAuthText = (rawText: string, providerId: OnlineProviderId): ClipboardAuthRecognition => {
    const trimmed = rawText.trim();
    if (!trimmed) return { kind: 'none' };

    const verificationUrl = extractSourceVerificationUrl(trimmed, providerId);
    if (verificationUrl) {
        return { kind: 'verification-url', url: verificationUrl };
    }

    // Reject arbitrary non-provider URLs so pasting a random link does not pollute the Cookie field.
    if (/^https?:\/\//i.test(trimmed)) {
        return { kind: 'none' };
    }

    const normalized = trimmed.replace(/^cookie:\s*/i, '').trim();
    const looksLikeBandcampCookie = providerId === 'bandcamp' && /\bidentity=[^;\s]{6,}/i.test(normalized);
    const looksLikeSoundCloudCookie = providerId === 'soundcloud'
        && (/\boauth_token=[^;\s]{6,}/i.test(normalized) || /^2-\d+-[A-Za-z0-9_-]{6,}$/.test(normalized));
    const looksLikeGenericCookie = /[^=\s;]+=[^;\s]{6,}/.test(normalized);

    if (looksLikeBandcampCookie || looksLikeSoundCloudCookie || looksLikeGenericCookie) {
        return { kind: 'cookie', cookie: trimmed };
    }
    return { kind: 'none' };
};

/** Opens the source's login page in a package-locked Android system browser and returns structured launch details. */
export const openExternalSourceLoginDetailed = async (
    providerId: OnlineProviderId,
): Promise<AndroidExternalUrlLaunchResult> => {
    const url = getExternalSourceLoginUrl(providerId);
    if (!url) {
        return {
            launched: false,
            mode: 'none',
            browserPackage: null,
            errorCode: 'invalid_url',
            url: null,
        };
    }
    return await openAndroidExternalBrowserUrl(url);
};

/** Opens the source's login page in the external Android system browser (or a new browser tab in web preview). */
export const openExternalSourceLogin = async (providerId: OnlineProviderId): Promise<boolean> => (
    (await openExternalSourceLoginDetailed(providerId)).launched
);

/** Queries native Android for installed official companion apps (Bandcamp / SoundCloud). */
export const queryInstalledOfficialSourceApps = async (): Promise<AndroidSourceExternalAppsMap> => {
    const plugin = getAndroidNativePlugin();
    if (!isCapacitorNativeAndroid() || !plugin?.getSourceExternalApps) {
        return {};
    }
    try {
        return await plugin.getSourceExternalApps();
    } catch {
        return {};
    }
};

/** Launches the installed official Android companion app for `providerId` when available. */
export const launchOfficialSourceApp = async (
    providerId: OnlineProviderId,
): Promise<AndroidOfficialAppLaunchResult> => {
    const plugin = getAndroidNativePlugin();
    if (!isCapacitorNativeAndroid() || !plugin?.openOfficialSourceApp) {
        return { launched: false, installed: false, packageName: '' };
    }
    try {
        return await plugin.openOfficialSourceApp({ sourceId: providerId });
    } catch {
        return { launched: false, installed: false, packageName: '' };
    }
};
