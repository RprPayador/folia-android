import { useMemo } from 'react';
import { create } from 'zustand';
import {
    ANDROID_APP_VERSION,
    ANDROID_BUILD_VERSION_CODE,
    isCapacitorNativeAndroid,
    resolveAndroidVersionSnapshot,
    type AndroidAppInfo,
    type AndroidVersionSnapshot,
} from '../../utils/androidRuntime';
import {
    checkAndroidUpdates,
    type AndroidReleaseInfo,
    type AndroidUpdateCheckErrorCode,
} from '../../services/androidUpdateService';

// Holds the runtime Android package version (native APK vs web preview) and manual GitHub Release update check state.

export type AndroidUpdateStatus = 'idle' | 'checking' | 'up-to-date' | 'update-available' | 'offline' | 'error';

interface AndroidVersionState {
    nativeAppInfo: AndroidAppInfo | null;
    updateStatus: AndroidUpdateStatus;
    latestRelease: AndroidReleaseInfo | null;
    errorCode: AndroidUpdateCheckErrorCode | null;
    httpStatus: number | null;
    checkedAt: number | null;
    setNativeAppInfo: (info: AndroidAppInfo | null) => void;
    checkForUpdates: () => Promise<void>;
    resetUpdateState: () => void;
}

export const useAndroidVersionStore = create<AndroidVersionState>((set, get) => ({
    nativeAppInfo: null,
    updateStatus: 'idle',
    latestRelease: null,
    errorCode: null,
    httpStatus: null,
    checkedAt: null,
    setNativeAppInfo: nativeAppInfo => set({ nativeAppInfo }),
    checkForUpdates: async () => {
        if (get().updateStatus === 'checking') return;
        const snapshot = resolveAndroidVersionSnapshot(get().nativeAppInfo);
        set({
            updateStatus: 'checking',
            errorCode: null,
            httpStatus: null,
        });
        const result = await checkAndroidUpdates({ currentVersion: snapshot.version });
        if (result.status === 'up-to-date' || result.status === 'update-available') {
            set({
                updateStatus: result.status,
                latestRelease: result.release,
                errorCode: null,
                httpStatus: null,
                checkedAt: result.checkedAt,
            });
            return;
        }
        if (result.status === 'offline') {
            set({
                updateStatus: 'offline',
                errorCode: result.errorCode,
                httpStatus: null,
                checkedAt: result.checkedAt,
            });
            return;
        }
        set({
            updateStatus: 'error',
            errorCode: result.errorCode,
            httpStatus: result.httpStatus ?? null,
            checkedAt: result.checkedAt,
        });
    },
    resetUpdateState: () => set({
        updateStatus: 'idle',
        latestRelease: null,
        errorCode: null,
        httpStatus: null,
        checkedAt: null,
    }),
}));

/** Reactive hook returning the authoritative Android version snapshot (native APK vs explicit web preview). */
export const useAndroidVersionInfo = (): AndroidVersionSnapshot => {
    const nativeAppInfo = useAndroidVersionStore(state => state.nativeAppInfo);
    const nativePlatform = isCapacitorNativeAndroid();
    return useMemo(
        () => resolveAndroidVersionSnapshot(nativeAppInfo, nativePlatform, ANDROID_APP_VERSION, ANDROID_BUILD_VERSION_CODE),
        [nativeAppInfo, nativePlatform],
    );
};
