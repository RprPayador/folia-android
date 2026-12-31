// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AndroidUpdateSection } from '../../../src/components/android/AndroidUpdateSection';
import { AndroidReleaseNotesContent } from '../../../src/components/android/AndroidReleaseNotesContent';
import { AndroidSystemSettingsGroup } from '../../../src/components/android/AndroidSystemSettingsGroup';
import { useAndroidVersionStore } from '../../../src/components/android/androidVersionStore';
import { ANDROID_RELEASES_URL, type AndroidReleaseInfo, type AndroidUpdateCheckErrorCode } from '../../../src/services/androidUpdateService';
import * as outsideLink from '../../../src/utils/system/outsideLink';
import * as platformRuntime from '../../../src/platform/runtime';
import * as androidShare from '../../../src/utils/androidShare';
import { useStatusMessageStore } from '../../../src/stores/useStatusMessageStore';

// Verifies AndroidUpdateSection error mapping, release notes, and external link actions, plus AndroidSystemSettingsGroup native settings/share fallbacks.

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal();
    return {
        ...(actual as Record<string, unknown>),
        useTranslation: () => ({
            t: (key: string, params?: Record<string, unknown>) => (
                params ? `${key}:${JSON.stringify(params)}` : key
            ),
        }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_RELEASE: AndroidReleaseInfo = {
    tagName: 'v0.9.5',
    version: '0.9.5',
    name: 'Folia Android 0.9.5',
    body: '## Highlights\n- Faster list virtualization\n- Better tablet split stage',
    publishedAt: '2026-12-21T00:00:00Z',
    htmlUrl: 'https://github.com/RprPayador/folia-android/releases/tag/v0.9.5',
    prerelease: false,
};

const resetStores = () => {
    useAndroidVersionStore.setState({
        nativeAppInfo: null,
        updateStatus: 'idle',
        latestRelease: null,
        errorCode: null,
        httpStatus: null,
        checkedAt: null,
    });
    useStatusMessageStore.setState({ message: null });
};

describe('AndroidUpdateSection', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        resetStores();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        resetStores();
        vi.restoreAllMocks();
    });

    it('disables the check button while checking and invokes checkForUpdates when clicked', async () => {
        const checkForUpdates = vi.fn().mockResolvedValue(undefined);
        useAndroidVersionStore.setState({ checkForUpdates, updateStatus: 'idle' });

        await act(async () => {
            root.render(React.createElement(AndroidUpdateSection));
        });

        const checkBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-check-updates-btn"]');
        expect(checkBtn).not.toBeNull();
        expect(checkBtn?.disabled).toBe(false);
        expect(checkBtn?.textContent).toContain('android.updates.checkNow');

        await act(async () => {
            checkBtn?.click();
        });
        expect(checkForUpdates).toHaveBeenCalledTimes(1);

        await act(async () => {
            useAndroidVersionStore.setState({ updateStatus: 'checking' });
        });
        expect(checkBtn?.disabled).toBe(true);
        expect(checkBtn?.textContent).toContain('android.updates.checking');
    });

    it('maps all 6 error codes to their expected messages and opens the releases page on click', async () => {
        const openLinkSpy = vi.spyOn(outsideLink, 'openOutsideLink').mockResolvedValue(undefined);

        const cases: Array<{ errorCode: AndroidUpdateCheckErrorCode; httpStatus: number | null; expected: string }> = [
            { errorCode: 'rate-limited', httpStatus: 403, expected: 'android.updates.errorRateLimited' },
            { errorCode: 'timeout', httpStatus: null, expected: 'android.updates.errorTimeout' },
            { errorCode: 'no-releases', httpStatus: null, expected: 'android.updates.errorNoReleases' },
            { errorCode: 'invalid-response', httpStatus: null, expected: 'android.updates.errorInvalidResponse' },
            { errorCode: 'http-error', httpStatus: 502, expected: 'android.updates.errorHttp:{"status":502}' },
            { errorCode: 'network', httpStatus: null, expected: 'android.updates.errorNetwork' },
        ];

        await act(async () => {
            root.render(React.createElement(AndroidUpdateSection));
        });

        for (const testCase of cases) {
            await act(async () => {
                useAndroidVersionStore.setState({
                    updateStatus: 'error',
                    errorCode: testCase.errorCode,
                    httpStatus: testCase.httpStatus,
                });
            });

            const errorRow = container.querySelector('[data-testid="android-update-status-error"]');
            expect(errorRow).not.toBeNull();
            expect(errorRow?.textContent).toContain(testCase.expected);
            const errorIcon = errorRow?.querySelector('svg');
            expect(errorIcon?.getAttribute('class')).toContain('var(--st-err,var(--android-like-cloud-ink,#ef6f6f))');
            expect(errorIcon?.getAttribute('class')).not.toContain('text-rose-500');
        }

        const openReleasesBtn = container.querySelector<HTMLButtonElement>(
            '[data-testid="android-update-status-error"] button',
        );
        await act(async () => {
            openReleasesBtn?.click();
        });
        expect(openLinkSpy).toHaveBeenCalledWith(ANDROID_RELEASES_URL);
    });

    it('renders formatted release notes for update-available, supports up-to-date link, and retries on offline', async () => {
        const openLinkSpy = vi.spyOn(outsideLink, 'openOutsideLink').mockResolvedValue(undefined);
        const checkForUpdates = vi.fn().mockResolvedValue(undefined);
        useAndroidVersionStore.setState({
            checkForUpdates,
            updateStatus: 'update-available',
            latestRelease: SAMPLE_RELEASE,
        });

        await act(async () => {
            root.render(React.createElement(AndroidUpdateSection, { sub: true }));
        });

        const availableRow = container.querySelector('[data-testid="android-update-status-available"]');
        expect(availableRow).not.toBeNull();
        expect(availableRow?.textContent).toContain('Faster list virtualization');
        expect(availableRow?.textContent).toContain('Better tablet split stage');

        const openReleaseBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-open-release-btn"]');
        await act(async () => {
            openReleaseBtn?.click();
        });
        expect(openLinkSpy).toHaveBeenCalledWith(SAMPLE_RELEASE.htmlUrl);

        // up-to-date state opens release URL
        await act(async () => {
            useAndroidVersionStore.setState({ updateStatus: 'up-to-date', latestRelease: SAMPLE_RELEASE });
        });
        const upToDateRow = container.querySelector('[data-testid="android-update-status-uptodate"]');
        const upToDateIcon = upToDateRow?.querySelector('svg');
        expect(upToDateIcon?.getAttribute('class')).toContain('var(--st-ok,var(--android-status-ok,#34d399))');
        expect(upToDateIcon?.getAttribute('class')).not.toContain('text-emerald-500');
        const upToDateBtn = upToDateRow?.querySelector<HTMLButtonElement>('button');
        await act(async () => {
            upToDateBtn?.click();
        });
        expect(openLinkSpy).toHaveBeenCalledTimes(2);
        expect(openLinkSpy).toHaveBeenLastCalledWith(SAMPLE_RELEASE.htmlUrl);

        // offline state retries update check
        await act(async () => {
            useAndroidVersionStore.setState({ updateStatus: 'offline', errorCode: 'offline' });
        });
        const offlineRow = container.querySelector('[data-testid="android-update-status-offline"]');
        const offlineIcon = offlineRow?.querySelector('svg');
        expect(offlineIcon?.getAttribute('class')).toContain('var(--st-warn,var(--android-warning-ink,#fcd34d))');
        expect(offlineIcon?.getAttribute('class')).not.toContain('text-amber-500');
        const retryBtn = offlineRow?.querySelector<HTMLButtonElement>('button');
        await act(async () => {
            retryBtn?.click();
        });
        expect(checkForUpdates).toHaveBeenCalledTimes(1);
    });

    it('pre-mounts visually hidden polite and assertive LiveStatus regions and announces update outcomes with re-announce refresh', async () => {
        await act(async () => {
            root.render(React.createElement(AndroidUpdateSection));
        });

        const polite = container.querySelector<HTMLElement>('[data-testid="android-update-live-polite"]')!;
        const assertive = container.querySelector<HTMLElement>('[data-testid="android-update-live-assertive"]')!;
        expect(polite).not.toBeNull();
        expect(assertive).not.toBeNull();

        // Idle state: both live regions are pre-mounted, visually hidden, and empty.
        expect(polite.getAttribute('role')).toBe('status');
        expect(polite.getAttribute('aria-live')).toBe('polite');
        expect(polite.getAttribute('aria-atomic')).toBe('true');
        expect(polite.className).toContain('sr-only');
        expect(polite.textContent).toBe('');

        expect(assertive.getAttribute('role')).toBe('alert');
        expect(assertive.getAttribute('aria-live')).toBe('assertive');
        expect(assertive.getAttribute('aria-atomic')).toBe('true');
        expect(assertive.className).toContain('sr-only');
        expect(assertive.textContent).toBe('');

        // Checking announces politely.
        await act(async () => {
            useAndroidVersionStore.setState({ updateStatus: 'checking' });
        });
        expect(polite.textContent).toBe('android.updates.checking');
        expect(assertive.textContent).toBe('');

        // up-to-date announces politely and replaces inner node when checkedAt changes on repeat check.
        await act(async () => {
            useAndroidVersionStore.setState({
                updateStatus: 'up-to-date',
                latestRelease: SAMPLE_RELEASE,
                checkedAt: 1000,
            });
        });
        expect(polite.textContent).toContain('android.updates.upToDate');
        expect(assertive.textContent).toBe('');
        const firstUpToDateChild = polite.firstElementChild;
        expect(firstUpToDateChild).not.toBeNull();

        await act(async () => {
            useAndroidVersionStore.setState({
                updateStatus: 'up-to-date',
                latestRelease: SAMPLE_RELEASE,
                checkedAt: 2000,
            });
        });
        expect(polite.textContent).toContain('android.updates.upToDate');
        expect(polite.firstElementChild).not.toBe(firstUpToDateChild);

        // update-available announces politely.
        await act(async () => {
            useAndroidVersionStore.setState({
                updateStatus: 'update-available',
                latestRelease: SAMPLE_RELEASE,
                checkedAt: 3000,
            });
        });
        expect(polite.textContent).toContain('android.updates.updateAvailable');
        expect(assertive.textContent).toBe('');

        // offline announces assertively and clears polite channel.
        await act(async () => {
            useAndroidVersionStore.setState({
                updateStatus: 'offline',
                errorCode: 'offline',
                checkedAt: 4000,
            });
        });
        expect(polite.textContent).toBe('');
        expect(assertive.textContent).toBe('android.updates.offline');
        const firstOfflineChild = assertive.firstElementChild;

        // Repeated offline check with new checkedAt replaces inner node.
        await act(async () => {
            useAndroidVersionStore.setState({
                updateStatus: 'offline',
                errorCode: 'offline',
                checkedAt: 5000,
            });
        });
        expect(assertive.textContent).toBe('android.updates.offline');
        expect(assertive.firstElementChild).not.toBe(firstOfflineChild);

        // All 6 error codes announce assertively while polite stays empty.
        const errorCases: Array<{ errorCode: AndroidUpdateCheckErrorCode; httpStatus: number | null; expected: string }> = [
            { errorCode: 'rate-limited', httpStatus: 403, expected: 'android.updates.errorRateLimited' },
            { errorCode: 'timeout', httpStatus: null, expected: 'android.updates.errorTimeout' },
            { errorCode: 'no-releases', httpStatus: null, expected: 'android.updates.errorNoReleases' },
            { errorCode: 'invalid-response', httpStatus: null, expected: 'android.updates.errorInvalidResponse' },
            { errorCode: 'http-error', httpStatus: 503, expected: 'android.updates.errorHttp:{"status":503}' },
            { errorCode: 'network', httpStatus: null, expected: 'android.updates.errorNetwork' },
        ];

        for (let index = 0; index < errorCases.length; index += 1) {
            const testCase = errorCases[index];
            await act(async () => {
                useAndroidVersionStore.setState({
                    updateStatus: 'error',
                    errorCode: testCase.errorCode,
                    httpStatus: testCase.httpStatus,
                    checkedAt: 6000 + index,
                });
            });
            expect(polite.textContent).toBe('');
            expect(assertive.textContent).toBe(testCase.expected);
        }

        // Returning to idle clears both live regions.
        await act(async () => {
            useAndroidVersionStore.setState({
                updateStatus: 'idle',
                errorCode: null,
                httpStatus: null,
                checkedAt: null,
            });
        });
        expect(polite.textContent).toBe('');
        expect(assertive.textContent).toBe('');
    });

    it('skips announcing stale store status on initial mount until a subsequent check updates state', async () => {
        useAndroidVersionStore.setState({
            updateStatus: 'up-to-date',
            latestRelease: SAMPLE_RELEASE,
            checkedAt: 9000,
        });

        await act(async () => {
            root.render(React.createElement(AndroidUpdateSection));
        });

        const polite = container.querySelector<HTMLElement>('[data-testid="android-update-live-polite"]')!;
        const assertive = container.querySelector<HTMLElement>('[data-testid="android-update-live-assertive"]')!;
        expect(polite.textContent).toBe('');
        expect(assertive.textContent).toBe('');

        await act(async () => {
            useAndroidVersionStore.setState({
                updateStatus: 'up-to-date',
                latestRelease: SAMPLE_RELEASE,
                checkedAt: 10000,
            });
        });
        expect(polite.textContent).toContain('android.updates.upToDate');
    });

    it('mounts persistent LiveStatus regions inside AndroidReleaseNotesContent and announces outcomes', async () => {
        await act(async () => {
            root.render(React.createElement(AndroidReleaseNotesContent));
        });

        const polite = container.querySelector<HTMLElement>('[data-testid="android-update-live-polite"]')!;
        const assertive = container.querySelector<HTMLElement>('[data-testid="android-update-live-assertive"]')!;
        expect(polite).not.toBeNull();
        expect(assertive).not.toBeNull();
        expect(polite.textContent).toBe('');
        expect(assertive.textContent).toBe('');

        await act(async () => {
            useAndroidVersionStore.setState({
                updateStatus: 'update-available',
                latestRelease: SAMPLE_RELEASE,
                checkedAt: 11000,
            });
        });
        expect(polite.textContent).toContain('android.updates.updateAvailable');
        expect(assertive.textContent).toBe('');

        await act(async () => {
            useAndroidVersionStore.setState({
                updateStatus: 'error',
                errorCode: 'timeout',
                httpStatus: null,
                checkedAt: 12000,
            });
        });
        expect(polite.textContent).toBe('');
        expect(assertive.textContent).toBe('android.updates.errorTimeout');
    });
});

describe('AndroidSystemSettingsGroup', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        resetStores();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        resetStores();
        vi.restoreAllMocks();
    });

    it('dispatches openAppSettings for notifications, battery, and app targets when native plugin is present', async () => {
        const openAppSettings = vi.fn().mockResolvedValue(undefined);
        vi.spyOn(platformRuntime, 'isCapacitorNativeAndroid').mockReturnValue(true);
        vi.spyOn(platformRuntime, 'getAndroidNativePlugin').mockReturnValue({
            openAppSettings,
        } as unknown as ReturnType<typeof platformRuntime.getAndroidNativePlugin>);

        await act(async () => {
            root.render(React.createElement(AndroidSystemSettingsGroup));
        });

        // Native mode hides the web preview footer.
        expect(container.textContent).not.toContain('android.system.webPreviewFoot');

        const buttons: Array<[string, 'notifications' | 'battery' | 'app']> = [
            ['android-open-notifications-btn', 'notifications'],
            ['android-open-battery-btn', 'battery'],
            ['android-open-app-details-btn', 'app'],
        ];

        for (const [testId, expectedTarget] of buttons) {
            const btn = container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
            expect(btn).not.toBeNull();
            await act(async () => {
                btn?.click();
                await Promise.resolve();
            });
            expect(openAppSettings).toHaveBeenCalledWith({ target: expectedTarget });
        }

        expect(useStatusMessageStore.getState().message).toBeNull();
    });

    it('falls back to status message when non-native or when openAppSettings throws, and renders web preview footer', async () => {
        vi.spyOn(platformRuntime, 'isCapacitorNativeAndroid').mockReturnValue(false);
        const pluginSpy = vi.spyOn(platformRuntime, 'getAndroidNativePlugin').mockReturnValue(null);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        await act(async () => {
            root.render(React.createElement(AndroidSystemSettingsGroup));
        });

        expect(container.textContent).toContain('android.system.webPreviewFoot');

        const notifBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-open-notifications-btn"]');
        await act(async () => {
            notifBtn?.click();
            await Promise.resolve();
        });
        expect(useStatusMessageStore.getState().message).toMatchObject({
            type: 'info',
            text: 'android.system.nativeOnlyHint',
        });

        // Reset message and simulate native plugin throwing an error.
        useStatusMessageStore.setState({ message: null });
        pluginSpy.mockReturnValue({
            openAppSettings: vi.fn().mockRejectedValue(new Error('Intent failed')),
        } as unknown as ReturnType<typeof platformRuntime.getAndroidNativePlugin>);

        const batteryBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-open-battery-btn"]');
        await act(async () => {
            batteryBtn?.click();
            await Promise.resolve();
        });
        expect(warnSpy).toHaveBeenCalled();
        expect(useStatusMessageStore.getState().message).toMatchObject({
            type: 'info',
            text: 'android.system.nativeOnlyHint',
        });
    });

    it('reports clipboard and failed share outcomes via setStatusMessage', async () => {
        vi.spyOn(platformRuntime, 'isCapacitorNativeAndroid').mockReturnValue(false);
        const shareSpy = vi.spyOn(androidShare, 'shareAndroidText');

        await act(async () => {
            root.render(React.createElement(AndroidSystemSettingsGroup));
        });

        const shareBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-share-app-btn"]');
        expect(shareBtn).not.toBeNull();

        shareSpy.mockResolvedValueOnce('clipboard');
        await act(async () => {
            shareBtn?.click();
            await Promise.resolve();
        });
        expect(useStatusMessageStore.getState().message).toMatchObject({
            type: 'success',
            text: 'android.system.shareCopiedFallback',
        });

        shareSpy.mockResolvedValueOnce('failed');
        await act(async () => {
            shareBtn?.click();
            await Promise.resolve();
        });
        expect(useStatusMessageStore.getState().message).toMatchObject({
            type: 'error',
            text: 'android.system.shareFailed',
        });
    });

    it('renders health diagnostics, routes media channel repair button, and refreshes on foreground return', async () => {
        const openAppSettings = vi.fn().mockResolvedValue(undefined);
        const mutedAndRestricted: platformRuntime.AndroidSystemHealthStatus = {
            sdkInt: 34,
            ignoringBatteryOptimizations: false,
            powerSaveMode: true,
            backgroundRestricted: true,
            notificationsEnabled: true,
            notificationPermissionGranted: true,
            mediaChannelMuted: true,
            mediaChannelId: 'folia_media_playback',
            notificationsUsable: false,
            hasBatteryRestriction: true,
        };
        const healthySnapshot: platformRuntime.AndroidSystemHealthStatus = {
            sdkInt: 34,
            ignoringBatteryOptimizations: true,
            powerSaveMode: false,
            backgroundRestricted: false,
            notificationsEnabled: true,
            notificationPermissionGranted: true,
            mediaChannelMuted: false,
            mediaChannelId: 'folia_media_playback',
            notificationsUsable: true,
            hasBatteryRestriction: false,
        };

        const getSystemHealthStatus = vi.fn<() => Promise<platformRuntime.AndroidSystemHealthStatus>>()
            .mockResolvedValueOnce(mutedAndRestricted)
            .mockResolvedValueOnce(healthySnapshot);

        vi.spyOn(platformRuntime, 'isCapacitorNativeAndroid').mockReturnValue(true);
        vi.spyOn(platformRuntime, 'getAndroidNativePlugin').mockReturnValue({
            openAppSettings,
            getSystemHealthStatus,
        } as unknown as ReturnType<typeof platformRuntime.getAndroidNativePlugin>);

        await act(async () => {
            root.render(React.createElement(AndroidSystemSettingsGroup));
            await Promise.resolve();
        });

        expect(getSystemHealthStatus).toHaveBeenCalledTimes(1);

        const notifRow = container.querySelector('[data-testid="android-system-notifications-row"]');
        expect(notifRow?.textContent).toContain('android.system.health.mediaChannelMuted');
        expect(notifRow?.textContent).toContain('android.system.health.mediaChannelMutedSteps');

        const channelBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-open-notification-channel-btn"]');
        expect(channelBtn).not.toBeNull();
        await act(async () => {
            channelBtn?.click();
            await Promise.resolve();
        });
        expect(openAppSettings).toHaveBeenCalledWith({ target: 'notification_channel' });

        const batteryRow = container.querySelector('[data-testid="android-system-battery-row"]');
        expect(batteryRow?.textContent).toContain('android.system.health.batteryRestricted');
        expect(batteryRow?.textContent).toContain('android.system.health.batteryOptimized');
        expect(batteryRow?.textContent).toContain('android.system.health.batteryPowerSave');
        expect(batteryRow?.textContent).toContain('android.system.health.batterySteps');

        // Returning to foreground via native background event triggers automatic re-probe and clears warnings.
        await act(async () => {
            window.dispatchEvent(new CustomEvent(platformRuntime.ANDROID_BACKGROUND_EVENT, { detail: { background: false } }));
            await Promise.resolve();
        });

        expect(getSystemHealthStatus).toHaveBeenCalledTimes(2);
        expect(notifRow?.textContent).toContain('android.system.health.notificationsOk');
        expect(container.querySelector('[data-testid="android-open-notification-channel-btn"]')).toBeNull();
        expect(container.querySelector('[data-testid="android-system-notifications-guidance"]')).toBeNull();
        expect(batteryRow?.textContent).toContain('android.system.health.batteryOk');
        expect(container.querySelector('[data-testid="android-system-battery-guidance"]')).toBeNull();
    });

    it('renders permission denied and app notifications disabled diagnostics and refreshes on focus/visibilitychange', async () => {
        const permissionDenied: platformRuntime.AndroidSystemHealthStatus = {
            sdkInt: 33,
            ignoringBatteryOptimizations: true,
            powerSaveMode: false,
            backgroundRestricted: false,
            notificationsEnabled: true,
            notificationPermissionGranted: false,
            mediaChannelMuted: false,
            mediaChannelId: 'folia_media_playback',
            notificationsUsable: false,
            hasBatteryRestriction: false,
        };
        const appDisabled: platformRuntime.AndroidSystemHealthStatus = {
            ...permissionDenied,
            notificationPermissionGranted: true,
            notificationsEnabled: false,
        };

        const getSystemHealthStatus = vi.fn<() => Promise<platformRuntime.AndroidSystemHealthStatus>>()
            .mockResolvedValueOnce(permissionDenied)
            .mockResolvedValueOnce(appDisabled);

        vi.spyOn(platformRuntime, 'isCapacitorNativeAndroid').mockReturnValue(true);
        vi.spyOn(platformRuntime, 'getAndroidNativePlugin').mockReturnValue({
            openAppSettings: vi.fn().mockResolvedValue(undefined),
            getSystemHealthStatus,
        } as unknown as ReturnType<typeof platformRuntime.getAndroidNativePlugin>);

        await act(async () => {
            root.render(React.createElement(AndroidSystemSettingsGroup));
            await Promise.resolve();
        });

        const notifRow = container.querySelector('[data-testid="android-system-notifications-row"]');
        expect(notifRow?.textContent).toContain('android.system.health.notificationsPermissionDenied');
        expect(notifRow?.textContent).toContain('android.system.health.notificationsPermissionSteps');

        await act(async () => {
            window.dispatchEvent(new Event('focus'));
            await Promise.resolve();
        });

        expect(getSystemHealthStatus).toHaveBeenCalledTimes(2);
        expect(notifRow?.textContent).toContain('android.system.health.notificationsDisabled');
        expect(notifRow?.textContent).toContain('android.system.health.notificationsDisabledSteps');
    });

    it('degrades gracefully without error badges when getSystemHealthStatus rejects', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(platformRuntime, 'isCapacitorNativeAndroid').mockReturnValue(true);
        vi.spyOn(platformRuntime, 'getAndroidNativePlugin').mockReturnValue({
            openAppSettings: vi.fn().mockResolvedValue(undefined),
            getSystemHealthStatus: vi.fn().mockRejectedValue(new Error('probe failed')),
        } as unknown as ReturnType<typeof platformRuntime.getAndroidNativePlugin>);

        await act(async () => {
            root.render(React.createElement(AndroidSystemSettingsGroup));
            await Promise.resolve();
        });

        expect(warnSpy).toHaveBeenCalled();
        expect(container.querySelector('[role="status"]')).toBeNull();
        expect(container.querySelector('[data-testid="android-system-notifications-guidance"]')).toBeNull();
        expect(container.querySelector('[data-testid="android-system-battery-guidance"]')).toBeNull();
    });
});
