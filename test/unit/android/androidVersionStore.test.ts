// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as androidRuntime from '../../../src/utils/androidRuntime';
import * as androidUpdateService from '../../../src/services/androidUpdateService';
import { useAndroidVersionInfo, useAndroidVersionStore } from '../../../src/components/android/androidVersionStore';

// Verifies androidVersionStore update state machine, concurrency re-entrancy guard, resetUpdateState, and useAndroidVersionInfo snapshot resolution.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_RELEASE: androidUpdateService.AndroidReleaseInfo = {
    tagName: 'v0.9.0',
    version: '0.9.0',
    name: 'Folia Android 0.9.0',
    body: '- Added unit tests\n- Modularized streaming list',
    publishedAt: '2026-12-20T00:00:00Z',
    htmlUrl: 'https://github.com/RprPayador/folia-android/releases/tag/v0.9.0',
    prerelease: false,
};

const setCapacitorNative = (native: boolean) => {
    const win = window as Window & {
        Capacitor?: {
            isNativePlatform?: () => boolean;
            getPlatform?: () => string;
        };
    };
    if (native) {
        win.Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };
    } else {
        delete win.Capacitor;
    }
};

const resetStore = () => {
    useAndroidVersionStore.setState({
        nativeAppInfo: null,
        updateStatus: 'idle',
        latestRelease: null,
        errorCode: null,
        httpStatus: null,
        checkedAt: null,
    });
};

describe('androidVersionStore', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        resetStore();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        setCapacitorNative(false);
        resetStore();
        vi.restoreAllMocks();
    });

    it('transitions through checking -> up-to-date and update-available while guarding concurrent calls', async () => {
        setCapacitorNative(true);
        const deferred: { resolve: ((result: androidUpdateService.AndroidUpdateCheckResult) => void) | null } = {
            resolve: null,
        };
        const checkSpy = vi.spyOn(androidUpdateService, 'checkAndroidUpdates').mockImplementation(
            () => new Promise<androidUpdateService.AndroidUpdateCheckResult>(resolve => {
                deferred.resolve = resolve;
            }),
        );

        useAndroidVersionStore.getState().setNativeAppInfo({
            versionName: '0.8.2',
            versionCode: 82,
            packageName: 'top.izuna.foliamajor',
        });

        const firstPromise = useAndroidVersionStore.getState().checkForUpdates();
        expect(useAndroidVersionStore.getState().updateStatus).toBe('checking');
        expect(useAndroidVersionStore.getState().errorCode).toBeNull();
        expect(useAndroidVersionStore.getState().httpStatus).toBeNull();

        // Concurrent call while checking must be ignored.
        await useAndroidVersionStore.getState().checkForUpdates();
        expect(checkSpy).toHaveBeenCalledTimes(1);
        expect(checkSpy).toHaveBeenCalledWith({ currentVersion: '0.8.2' });

        deferred.resolve?.({
            status: 'update-available',
            currentVersion: '0.8.2',
            release: SAMPLE_RELEASE,
            checkedAt: 1_700_000_000_000,
        });
        await firstPromise;

        expect(useAndroidVersionStore.getState()).toMatchObject({
            updateStatus: 'update-available',
            latestRelease: SAMPLE_RELEASE,
            errorCode: null,
            httpStatus: null,
            checkedAt: 1_700_000_000_000,
        });

        // Subsequent check resolves to up-to-date.
        checkSpy.mockResolvedValueOnce({
            status: 'up-to-date',
            currentVersion: '0.8.2',
            release: { ...SAMPLE_RELEASE, tagName: 'v0.8.2', version: '0.8.2' },
            checkedAt: 1_700_000_010_000,
        });

        await useAndroidVersionStore.getState().checkForUpdates();
        expect(useAndroidVersionStore.getState()).toMatchObject({
            updateStatus: 'up-to-date',
            errorCode: null,
            httpStatus: null,
            checkedAt: 1_700_000_010_000,
        });
        expect(useAndroidVersionStore.getState().latestRelease?.tagName).toBe('v0.8.2');
    });

    it('records offline and error states with errorCode and httpStatus and clears them on resetUpdateState', async () => {
        const checkSpy = vi.spyOn(androidUpdateService, 'checkAndroidUpdates');

        checkSpy.mockResolvedValueOnce({
            status: 'offline',
            currentVersion: '0.8.2',
            errorCode: 'offline',
            checkedAt: 1_700_000_020_000,
        });

        await useAndroidVersionStore.getState().checkForUpdates();
        expect(useAndroidVersionStore.getState()).toMatchObject({
            updateStatus: 'offline',
            errorCode: 'offline',
            httpStatus: null,
            checkedAt: 1_700_000_020_000,
        });

        checkSpy.mockResolvedValueOnce({
            status: 'error',
            currentVersion: '0.8.2',
            errorCode: 'http-error',
            httpStatus: 503,
            checkedAt: 1_700_000_030_000,
        });

        await useAndroidVersionStore.getState().checkForUpdates();
        expect(useAndroidVersionStore.getState()).toMatchObject({
            updateStatus: 'error',
            errorCode: 'http-error',
            httpStatus: 503,
            checkedAt: 1_700_000_030_000,
        });

        useAndroidVersionStore.getState().resetUpdateState();
        expect(useAndroidVersionStore.getState()).toMatchObject({
            updateStatus: 'idle',
            latestRelease: null,
            errorCode: null,
            httpStatus: null,
            checkedAt: null,
        });
    });

    it('resolves useAndroidVersionInfo differently for native APK vs Web preview environments', async () => {
        setCapacitorNative(false);
        let snapshot: androidRuntime.AndroidVersionSnapshot | null = null;

        const Probe = () => {
            snapshot = useAndroidVersionInfo();
            return React.createElement('div', null, `${snapshot.version}:${snapshot.isPreview ? 'preview' : 'native'}`);
        };

        await act(async () => {
            root.render(React.createElement(Probe));
        });

        expect(snapshot).toMatchObject({
            version: androidRuntime.ANDROID_APP_VERSION,
            isPreview: true,
        });

        setCapacitorNative(true);
        await act(async () => {
            useAndroidVersionStore.getState().setNativeAppInfo({
                versionName: '1.2.3',
                versionCode: 123,
                packageName: 'top.izuna.foliamajor',
            });
        });

        expect(snapshot).toMatchObject({
            version: '1.2.3',
            versionCode: 123,
            isPreview: false,
        });
    });
});
