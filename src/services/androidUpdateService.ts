// Folia Android GitHub Releases update checker (RprPayador/folia-android). Never auto-downloads or installs APKs.

export const ANDROID_REPO_SLUG = 'RprPayador/folia-android';
export const ANDROID_REPO_URL = `https://github.com/${ANDROID_REPO_SLUG}`;
export const ANDROID_RELEASES_URL = `${ANDROID_REPO_URL}/releases`;
export const ANDROID_LATEST_RELEASE_API = `https://api.github.com/repos/${ANDROID_REPO_SLUG}/releases/latest`;
export const ANDROID_RELEASES_LIST_API = `https://api.github.com/repos/${ANDROID_REPO_SLUG}/releases?per_page=5`;

const CHECK_TIMEOUT_MS = 12_000;

export interface AndroidReleaseInfo {
    tagName: string;
    version: string;
    name: string;
    body: string;
    publishedAt: string | null;
    htmlUrl: string;
    prerelease: boolean;
}

export type AndroidUpdateCheckErrorCode =
    | 'offline'
    | 'timeout'
    | 'rate-limited'
    | 'http-error'
    | 'invalid-response'
    | 'no-releases'
    | 'network';

export type AndroidUpdateCheckResult =
    | {
        status: 'up-to-date';
        currentVersion: string;
        release: AndroidReleaseInfo;
        checkedAt: number;
    }
    | {
        status: 'update-available';
        currentVersion: string;
        release: AndroidReleaseInfo;
        checkedAt: number;
    }
    | {
        status: 'offline';
        currentVersion: string;
        errorCode: 'offline';
        checkedAt: number;
    }
    | {
        status: 'error';
        currentVersion: string;
        errorCode: Exclude<AndroidUpdateCheckErrorCode, 'offline'>;
        httpStatus?: number;
        checkedAt: number;
    };

interface ParsedVersion {
    core: [number, number, number];
    prerelease: string[];
}

/** Strips a leading "v" prefix and parses numeric semver segments plus optional prerelease identifiers. */
export const normalizeAndroidVersion = (raw: string): string => raw.trim().replace(/^v/i, '');

const parseVersion = (raw: string): ParsedVersion | null => {
    const cleaned = normalizeAndroidVersion(raw).split('+')[0] ?? '';
    const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/.exec(cleaned);
    if (!match) return null;
    const major = Number.parseInt(match[1], 10);
    const minor = match[2] ? Number.parseInt(match[2], 10) : 0;
    const patch = match[3] ? Number.parseInt(match[3], 10) : 0;
    if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return null;
    const prerelease = match[4] ? match[4].split('.').filter(Boolean) : [];
    return { core: [major, minor, patch], prerelease };
};

/**
 * Compares two semantic versions.
 * Returns -1 if `left < right`, 0 if equal, 1 if `left > right`, or null if either cannot be parsed.
 */
export const compareAndroidVersions = (left: string, right: string): -1 | 0 | 1 | null => {
    const a = parseVersion(left);
    const b = parseVersion(right);
    if (!a || !b) return null;
    for (let i = 0; i < 3; i += 1) {
        if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1;
    }
    if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
    if (a.prerelease.length === 0) return 1;
    if (b.prerelease.length === 0) return -1;
    const len = Math.max(a.prerelease.length, b.prerelease.length);
    for (let i = 0; i < len; i += 1) {
        const partA = a.prerelease[i];
        const partB = b.prerelease[i];
        if (partA === undefined) return -1;
        if (partB === undefined) return 1;
        const numA = /^\d+$/.test(partA) ? Number.parseInt(partA, 10) : null;
        const numB = /^\d+$/.test(partB) ? Number.parseInt(partB, 10) : null;
        if (numA !== null && numB !== null) {
            if (numA !== numB) return numA < numB ? -1 : 1;
        } else if (numA !== null) {
            return -1;
        } else if (numB !== null) {
            return 1;
        } else if (partA !== partB) {
            return partA < partB ? -1 : 1;
        }
    }
    return 0;
};

/** Validates that a release URL points strictly to the official Folia Android GitHub repository. */
export const resolveSafeReleaseUrl = (rawUrl: unknown): string => {
    if (typeof rawUrl === 'string') {
        const trimmed = rawUrl.trim();
        if (trimmed.startsWith(`${ANDROID_REPO_URL}/`)) {
            return trimmed;
        }
    }
    return ANDROID_RELEASES_URL;
};

/** Parses a single GitHub Release JSON object into sanitized plain-text fields. */
export const parseAndroidReleasePayload = (raw: unknown): AndroidReleaseInfo | null => {
    if (!raw || typeof raw !== 'object') return null;
    const record = raw as Record<string, unknown>;
    if (record.draft === true) return null;
    const tagName = typeof record.tag_name === 'string' ? record.tag_name.trim() : '';
    const version = normalizeAndroidVersion(tagName);
    if (!tagName || !parseVersion(version)) return null;
    const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : tagName;
    const body = typeof record.body === 'string' ? record.body.trim() : '';
    const publishedAt = typeof record.published_at === 'string' && record.published_at.trim()
        ? record.published_at.trim()
        : null;
    return {
        tagName,
        version,
        name,
        body,
        publishedAt,
        htmlUrl: resolveSafeReleaseUrl(record.html_url),
        prerelease: Boolean(record.prerelease),
    };
};

/** Strips common Markdown syntax into clean readable plain-text lines for safe rendering without HTML injection. */
export const formatReleaseNotesLines = (body: string, maxLines = 12): string[] => {
    if (!body.trim()) return [];
    const lines = body
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map(line => line
            .replace(/^#{1,6}\s+/, '')
            .replace(/^\s*[-*+]\s+/, '• ')
            .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
            .replace(/`([^`]+)`/g, '$1')
            .replace(/\*\*([^*]+)\*\*/g, '$1')
            .trim())
        .filter(line => line.length > 0 && !/^[-=_*]{3,}$/.test(line));
    return lines.slice(0, maxLines);
};

export interface CheckAndroidUpdatesOptions {
    currentVersion: string;
    fetchImpl?: typeof fetch;
    isOnline?: () => boolean;
    now?: () => number;
    timeoutMs?: number;
}

/** Queries RprPayador/folia-android GitHub Releases and compares against currentVersion without downloading binaries. */
export const checkAndroidUpdates = async ({
    currentVersion,
    fetchImpl = globalThis.fetch,
    isOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
    now = () => Date.now(),
    timeoutMs = CHECK_TIMEOUT_MS,
}: CheckAndroidUpdatesOptions): Promise<AndroidUpdateCheckResult> => {
    const cleanCurrent = normalizeAndroidVersion(currentVersion);
    if (!isOnline()) {
        return {
            status: 'offline',
            currentVersion: cleanCurrent,
            errorCode: 'offline',
            checkedAt: now(),
        };
    }

    const fetchJson = async (url: string): Promise<{ ok: boolean; status: number; data: unknown }> => {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        try {
            const response = await fetchImpl(url, {
                method: 'GET',
                credentials: 'omit',
                headers: {
                    Accept: 'application/vnd.github+json',
                },
                ...(controller ? { signal: controller.signal } : {}),
            });
            let data: unknown = null;
            try {
                data = await response.json();
            } catch {
                data = null;
            }
            return { ok: response.ok, status: response.status, data };
        } finally {
            if (timer !== null) clearTimeout(timer);
        }
    };

    try {
        let release: AndroidReleaseInfo | null = null;
        const latest = await fetchJson(ANDROID_LATEST_RELEASE_API);
        if (latest.ok) {
            release = parseAndroidReleasePayload(latest.data);
            if (!release) {
                return {
                    status: 'error',
                    currentVersion: cleanCurrent,
                    errorCode: 'invalid-response',
                    checkedAt: now(),
                };
            }
        } else if (latest.status === 404) {
            // Repository may only have prereleases or no published release yet; check the recent list safely.
            const list = await fetchJson(ANDROID_RELEASES_LIST_API);
            if (!list.ok) {
                return {
                    status: 'error',
                    currentVersion: cleanCurrent,
                    errorCode: list.status === 403 || list.status === 429 ? 'rate-limited' : 'http-error',
                    httpStatus: list.status,
                    checkedAt: now(),
                };
            }
            if (!Array.isArray(list.data)) {
                return {
                    status: 'error',
                    currentVersion: cleanCurrent,
                    errorCode: 'invalid-response',
                    checkedAt: now(),
                };
            }
            const candidates = list.data
                .map(parseAndroidReleasePayload)
                .filter((item): item is AndroidReleaseInfo => item !== null);
            release = candidates.find(item => !item.prerelease) ?? candidates[0] ?? null;
            if (!release) {
                return {
                    status: 'error',
                    currentVersion: cleanCurrent,
                    errorCode: 'no-releases',
                    checkedAt: now(),
                };
            }
        } else {
            return {
                status: 'error',
                currentVersion: cleanCurrent,
                errorCode: latest.status === 403 || latest.status === 429 ? 'rate-limited' : 'http-error',
                httpStatus: latest.status,
                checkedAt: now(),
            };
        }

        const comparison = compareAndroidVersions(cleanCurrent, release.version);
        if (comparison === null) {
            return {
                status: 'error',
                currentVersion: cleanCurrent,
                errorCode: 'invalid-response',
                checkedAt: now(),
            };
        }
        return {
            status: comparison < 0 ? 'update-available' : 'up-to-date',
            currentVersion: cleanCurrent,
            release,
            checkedAt: now(),
        };
    } catch (error) {
        if (!isOnline()) {
            return {
                status: 'offline',
                currentVersion: cleanCurrent,
                errorCode: 'offline',
                checkedAt: now(),
            };
        }
        const isAbort = error instanceof Error && (error.name === 'AbortError' || /abort/i.test(error.message));
        return {
            status: 'error',
            currentVersion: cleanCurrent,
            errorCode: isAbort ? 'timeout' : 'network',
            checkedAt: now(),
        };
    }
};
