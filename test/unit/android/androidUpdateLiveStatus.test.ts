// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { TFunction } from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    AndroidUpdateLiveStatus,
    resolveAndroidUpdateAnnouncement,
    resolveAndroidUpdateErrorMessage,
} from '../../../src/components/android/AndroidUpdateLiveStatus';
import { useAndroidVersionStore } from '../../../src/components/android/androidVersionStore';
import { ANDROID_APP_VERSION } from '../../../src/platform/runtime';
import type { AndroidReleaseInfo, AndroidUpdateCheckErrorCode } from '../../../src/services/androidUpdateService';

// Direct unit tests for AndroidUpdateLiveStatus error mapping, announcement guards, mount anti-replay, and dual-channel live regions.

const mockTranslate = (key: string, params?: Record<string, unknown>): string => (
    params ? `${key}:${JSON.stringify(params)}` : key
);

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal();
    return {
        ...(actual as Record<string, unknown>),
        useTranslation: () => ({
            t: mockTranslate,
        }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockT = mockTranslate as unknown as TFunction;

const SAMPLE_RELEASE: AndroidReleaseInfo = {
    tagName: 'v0.9.8',
    version: '0.9.8',
    name: 'Folia Android 0.9.8',
    body: 'Release notes',
    publishedAt: '2026-12-30T00:00:00Z',
    htmlUrl: 'https://github.com/RprPayador/folia-android/releases/tag/v0.9.8',
    prerelease: false,
};

const resetVersionStore = () => {
    useAndroidVersionStore.setState({
        nativeAppInfo: null,
        updateStatus: 'idle',
        latestRelease: null,
        errorCode: null,
        httpStatus: null,
        checkedAt: null,
    });
};

describe('resolveAndroidUpdateErrorMessage', () => {
    it('maps every AndroidUpdateCheckErrorCode and null fallbacks to localized copy', () => {
        const cases: Array<{
            errorCode: AndroidUpdateCheckErrorCode | null;
            httpStatus: number | null;
            expected: string;
        }> = [
            { errorCode: 'rate-limited', httpStatus: 403, expected: 'android.updates.errorRateLimited' },
            { errorCode: 'timeout', httpStatus: null, expected: 'android.updates.errorTimeout' },
            { errorCode: 'no-releases', httpStatus: null, expected: 'android.updates.errorNoReleases' },
            { errorCode: 'invalid-response', httpStatus: null, expected: 'android.updates.errorInvalidResponse' },
            { errorCode: 'http-error', httpStatus: 503, expected: 'android.updates.errorHttp:{"status":503}' },
            { errorCode: 'http-error', httpStatus: null, expected: 'android.updates.errorHttp:{"status":0}' },
            { errorCode: 'offline', httpStatus: null, expected: 'android.updates.errorNetwork' },
            { errorCode: 'network', httpStatus: null, expected: 'android.updates.errorNetwork' },
            { errorCode: null, httpStatus: null, expected: 'android.updates.errorNetwork' },
        ];

        for (const testCase of cases) {
            expect(resolveAndroidUpdateErrorMessage(mockT, testCase.errorCode, testCase.httpStatus))
                .toBe(testCase.expected);
        }
    });
});

describe('resolveAndroidUpdateAnnouncement', () => {
    it('returns empty announcements for idle and when up-to-date or update-available lacks latestRelease', () => {
        expect(resolveAndroidUpdateAnnouncement(mockT, {
            updateStatus: 'idle',
            currentVersion: '0.9.7',
            latestRelease: SAMPLE_RELEASE,
            errorCode: null,
            httpStatus: null,
        })).toEqual({ politeness: null, text: '' });

        expect(resolveAndroidUpdateAnnouncement(mockT, {
            updateStatus: 'up-to-date',
            currentVersion: '0.9.7',
            latestRelease: null,
            errorCode: null,
            httpStatus: null,
        })).toEqual({ politeness: null, text: '' });

        expect(resolveAndroidUpdateAnnouncement(mockT, {
            updateStatus: 'update-available',
            currentVersion: '0.9.7',
            latestRelease: null,
            errorCode: null,
            httpStatus: null,
        })).toEqual({ politeness: null, text: '' });
    });

    it('resolves polite announcements for checking, up-to-date, and update-available', () => {
        expect(resolveAndroidUpdateAnnouncement(mockT, {
            updateStatus: 'checking',
            currentVersion: '0.9.7',
            latestRelease: null,
            errorCode: null,
            httpStatus: null,
        })).toEqual({
            politeness: 'polite',
            text: 'android.updates.checking',
        });

        expect(resolveAndroidUpdateAnnouncement(mockT, {
            updateStatus: 'up-to-date',
            currentVersion: '0.9.7',
            latestRelease: SAMPLE_RELEASE,
            errorCode: null,
            httpStatus: null,
        })).toEqual({
            politeness: 'polite',
            text: 'android.updates.upToDate:{"version":"0.9.7","latest":"v0.9.8"}',
        });

        expect(resolveAndroidUpdateAnnouncement(mockT, {
            updateStatus: 'update-available',
            currentVersion: '0.9.7',
            latestRelease: SAMPLE_RELEASE,
            errorCode: null,
            httpStatus: null,
        })).toEqual({
            politeness: 'polite',
            text: 'android.updates.updateAvailable:{"version":"v0.9.8"}',
        });
    });

    it('resolves assertive announcements for offline and error including null errorCode and httpStatus fallback', () => {
        expect(resolveAndroidUpdateAnnouncement(mockT, {
            updateStatus: 'offline',
            currentVersion: '0.9.7',
            latestRelease: null,
            errorCode: 'offline',
            httpStatus: null,
        })).toEqual({
            politeness: 'assertive',
            text: 'android.updates.offline',
        });

        expect(resolveAndroidUpdateAnnouncement(mockT, {
            updateStatus: 'error',
            currentVersion: '0.9.7',
            latestRelease: null,
            errorCode: 'http-error',
            httpStatus: null,
        })).toEqual({
            politeness: 'assertive',
            text: 'android.updates.errorHttp:{"status":0}',
        });

        expect(resolveAndroidUpdateAnnouncement(mockT, {
            updateStatus: 'error',
            currentVersion: '0.9.7',
            latestRelease: null,
            errorCode: null,
            httpStatus: null,
        })).toEqual({
            politeness: 'assertive',
            text: 'android.updates.errorNetwork',
        });
    });
});

describe('AndroidUpdateLiveStatus component', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        resetVersionStore();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        resetVersionStore();
        vi.restoreAllMocks();
    });

    it('suppresses stale announcements captured on mount until the store snapshot changes', async () => {
        useAndroidVersionStore.setState({
            updateStatus: 'update-available',
            latestRelease: SAMPLE_RELEASE,
            checkedAt: 1000,
        });

        await act(async () => {
            root.render(React.createElement(AndroidUpdateLiveStatus));
        });

        const polite = container.querySelector<HTMLElement>('[data-testid="android-update-live-polite"]');
        const assertive = container.querySelector<HTMLElement>('[data-testid="android-update-live-assertive"]');
        expect(polite).not.toBeNull();
        expect(assertive).not.toBeNull();

        expect(polite?.getAttribute('role')).toBe('status');
        expect(polite?.getAttribute('aria-live')).toBe('polite');
        expect(polite?.getAttribute('aria-atomic')).toBe('true');
        expect(polite?.className).toContain('sr-only');
        expect(polite?.textContent).toBe('');

        expect(assertive?.getAttribute('role')).toBe('alert');
        expect(assertive?.getAttribute('aria-live')).toBe('assertive');
        expect(assertive?.getAttribute('aria-atomic')).toBe('true');
        expect(assertive?.className).toContain('sr-only');
        expect(assertive?.textContent).toBe('');

        // Updating checkedAt changes snapshotKey and activates announcement.
        await act(async () => {
            useAndroidVersionStore.setState({ checkedAt: 2000 });
        });
        expect(polite?.textContent).toBe('android.updates.updateAvailable:{"version":"v0.9.8"}');
        expect(assertive?.textContent).toBe('');
    });

    it('switches cleanly between polite and assertive channels across update lifecycle states', async () => {
        await act(async () => {
            root.render(React.createElement(AndroidUpdateLiveStatus));
        });

        const polite = container.querySelector<HTMLElement>('[data-testid="android-update-live-polite"]');
        const assertive = container.querySelector<HTMLElement>('[data-testid="android-update-live-assertive"]');

        // checking -> polite
        await act(async () => {
            useAndroidVersionStore.setState({ updateStatus: 'checking', checkedAt: 100 });
        });
        expect(polite?.textContent).toBe('android.updates.checking');
        expect(assertive?.textContent).toBe('');

        // up-to-date without latestRelease -> empty guard
        await act(async () => {
            useAndroidVersionStore.setState({ updateStatus: 'up-to-date', latestRelease: null, checkedAt: 200 });
        });
        expect(polite?.textContent).toBe('');
        expect(assertive?.textContent).toBe('');

        // up-to-date with latestRelease -> polite, refreshes DOM node when checkedAt changes
        await act(async () => {
            useAndroidVersionStore.setState({ updateStatus: 'up-to-date', latestRelease: SAMPLE_RELEASE, checkedAt: 300 });
        });
        expect(polite?.textContent).toBe(
            `android.updates.upToDate:${JSON.stringify({ version: ANDROID_APP_VERSION, latest: 'v0.9.8' })}`,
        );
        expect(assertive?.textContent).toBe('');
        const firstChild = polite?.firstElementChild;
        expect(firstChild).not.toBeNull();

        await act(async () => {
            useAndroidVersionStore.setState({ checkedAt: 400 });
        });
        expect(polite?.firstElementChild).not.toBe(firstChild);

        // offline -> assertive, clears polite
        await act(async () => {
            useAndroidVersionStore.setState({ updateStatus: 'offline', errorCode: 'offline', checkedAt: 500 });
        });
        expect(polite?.textContent).toBe('');
        expect(assertive?.textContent).toBe('android.updates.offline');

        // error with http-error + null httpStatus -> assertive with status 0
        await act(async () => {
            useAndroidVersionStore.setState({ updateStatus: 'error', errorCode: 'http-error', httpStatus: null, checkedAt: 600 });
        });
        expect(polite?.textContent).toBe('');
        expect(assertive?.textContent).toBe('android.updates.errorHttp:{"status":0}');

        // error with null errorCode -> assertive network fallback
        await act(async () => {
            useAndroidVersionStore.setState({ updateStatus: 'error', errorCode: null, httpStatus: null, checkedAt: 700 });
        });
        expect(polite?.textContent).toBe('');
        expect(assertive?.textContent).toBe('android.updates.errorNetwork');

        // idle -> clears both channels
        await act(async () => {
            useAndroidVersionStore.setState({ updateStatus: 'idle', errorCode: null, httpStatus: null, checkedAt: 800 });
        });
        expect(polite?.textContent).toBe('');
        expect(assertive?.textContent).toBe('');
    });
});
