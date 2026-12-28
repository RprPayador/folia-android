// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    getAndroidNativePlugin,
    getElectronBridge,
    getElectronBridgeWithMethods,
    getElectronMethod,
    getRuntimePlatform,
    hasAndroidLocalLibraryBridge,
    hasElectronMethod,
    hasElectronMethods,
    isAndroidRuntime,
    isCapacitorNativeAndroid,
    isElectronRuntime,
    isWebRuntime,
    resolveAndroidDevicePixelRatioCap,
    resolveAndroidNativeSourceApiBase,
    supportsPonder,
    supportsScratchpad,
} from '../../../src/platform/runtime';

// Verifies runtime platform precedence (Electron > Android > Web), SSR safety, and bridge helpers.

const clearRuntimeGlobals = () => {
    if (typeof window === 'undefined') return;
    const win = window as unknown as Record<string, unknown>;
    win.electron = undefined;
    win.Capacitor = undefined;
};

describe('src/platform/runtime', () => {
    beforeEach(() => {
        vi.unstubAllEnvs();
        clearRuntimeGlobals();
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        clearRuntimeGlobals();
    });

    it('defaults to web runtime when neither Electron nor Android signals exist', () => {
        vi.stubEnv('MODE', 'production');
        vi.stubEnv('VITE_ANDROID_APP', '');

        expect(getRuntimePlatform()).toBe('web');
        expect(isWebRuntime()).toBe(true);
        expect(isElectronRuntime()).toBe(false);
        expect(isAndroidRuntime()).toBe(false);
        expect(isCapacitorNativeAndroid()).toBe(false);
        expect(getElectronBridge()).toBeNull();
        expect(hasElectronMethod('saveSettings')).toBe(false);
        expect(getAndroidNativePlugin()).toBeNull();
    });

    it('detects Electron runtime and exposes bridge methods safely', () => {
        const saveSettings = vi.fn();
        const bridge = { saveSettings } as unknown as NonNullable<Window['electron']>;
        (window as unknown as { electron?: NonNullable<Window['electron']> }).electron = bridge;

        expect(getRuntimePlatform()).toBe('electron');
        expect(isElectronRuntime()).toBe(true);
        expect(isAndroidRuntime()).toBe(false);
        expect(isWebRuntime()).toBe(false);
        expect(getElectronBridge()).toBe(bridge);
        expect(hasElectronMethod('saveSettings')).toBe(true);
        expect(hasElectronMethod('getSettings')).toBe(false);
    });

    it('detects native Capacitor Android runtime and resolves the native plugin', () => {
        const plugin = { setKeepScreenOn: vi.fn() };
        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: {
                FoliaAndroid: plugin,
            },
        };

        expect(getRuntimePlatform()).toBe('android');
        expect(isAndroidRuntime()).toBe(true);
        expect(isCapacitorNativeAndroid()).toBe(true);
        expect(isElectronRuntime()).toBe(false);
        expect(isWebRuntime()).toBe(false);
        expect(getAndroidNativePlugin()).toBe(plugin);
    });

    it('detects Android Web preview mode when VITE_ANDROID_APP=true in production mode', () => {
        vi.stubEnv('MODE', 'production');
        vi.stubEnv('VITE_ANDROID_APP', 'true');

        expect(getRuntimePlatform()).toBe('android');
        expect(isAndroidRuntime()).toBe(true);
        expect(isCapacitorNativeAndroid()).toBe(false);
        expect(isElectronRuntime()).toBe(false);
        expect(isWebRuntime()).toBe(false);
    });

    it('prioritizes Electron over Android when both signals are present simultaneously', () => {
        const bridge = { getSettings: vi.fn() } as unknown as NonNullable<Window['electron']>;
        (window as unknown as { electron?: NonNullable<Window['electron']> }).electron = bridge;
        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };

        expect(getRuntimePlatform()).toBe('electron');
        expect(isElectronRuntime()).toBe(true);
        expect(isAndroidRuntime()).toBe(false);
        expect(isWebRuntime()).toBe(false);
    });

    it('returns web runtime safely when window is undefined (SSR)', () => {
        vi.stubEnv('MODE', 'production');
        vi.stubEnv('VITE_ANDROID_APP', '');
        vi.stubGlobal('window', undefined);

        expect(getElectronBridge()).toBeNull();
        expect(hasElectronMethod('getSettings')).toBe(false);
        expect(hasElectronMethods('getSettings', 'saveSettings')).toBe(false);
        expect(getElectronMethod('getSettings')).toBeNull();
        expect(getElectronBridgeWithMethods('getSettings')).toBeNull();
        expect(isElectronRuntime()).toBe(false);
        expect(isAndroidRuntime()).toBe(false);
        expect(isCapacitorNativeAndroid()).toBe(false);
        expect(getRuntimePlatform()).toBe('web');
        expect(isWebRuntime()).toBe(true);
        expect(getAndroidNativePlugin()).toBeNull();
        expect(resolveAndroidNativeSourceApiBase('netease')).toBe('');
    });

    it('supports batch Electron method checks and narrowed bridge/method getters', () => {
        const getCoverCache = vi.fn();
        const saveCoverCache = vi.fn();
        const bridge = { getCoverCache, saveCoverCache } as unknown as NonNullable<Window['electron']>;
        (window as unknown as { electron?: NonNullable<Window['electron']> }).electron = bridge;

        expect(hasElectronMethods('getCoverCache', 'saveCoverCache')).toBe(true);
        expect(hasElectronMethods('getCoverCache', 'removeCoverCache')).toBe(false);
        expect(getElectronMethod('getCoverCache')).toBe(getCoverCache);
        expect(getElectronMethod('removeCoverCache')).toBeNull();
        expect(getElectronBridgeWithMethods('getCoverCache', 'saveCoverCache')).toBe(bridge);
        expect(getElectronBridgeWithMethods('getCoverCache', 'removeCoverCache')).toBeNull();
    });

    it('gates resolveAndroidNativeSourceApiBase strictly behind Electron > Android > Web precedence', () => {
        vi.stubEnv('MODE', 'production');
        vi.stubEnv('VITE_ANDROID_APP', 'true');

        expect(resolveAndroidNativeSourceApiBase('netease')).toBe('/__folia_source_api/netease');

        const bridge = { getSettings: vi.fn() } as unknown as NonNullable<Window['electron']>;
        (window as unknown as { electron?: NonNullable<Window['electron']> }).electron = bridge;

        expect(getRuntimePlatform()).toBe('electron');
        expect(isAndroidRuntime()).toBe(false);
        expect(resolveAndroidNativeSourceApiBase('netease')).toBe('');
    });

    it('gates supportsPonder, supportsScratchpad, resolveAndroidDevicePixelRatioCap, and hasAndroidLocalLibraryBridge behind Electron > Android > Web precedence', () => {
        const originalDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 3 });

        try {
            // Standard Web runtime
            vi.stubEnv('MODE', 'production');
            vi.stubEnv('VITE_ANDROID_APP', '');
            expect(supportsPonder()).toBe(true);
            expect(supportsScratchpad()).toBe(true);
            expect(resolveAndroidDevicePixelRatioCap()).toBe(3);
            expect(hasAndroidLocalLibraryBridge()).toBe(false);

            // Native Capacitor Android runtime with SAF local library bridge
            const plugin = {
                pickLocalDirectory: vi.fn(),
                scanLocalDirectory: vi.fn(),
            };
            (window as unknown as { Capacitor?: unknown }).Capacitor = {
                isNativePlatform: () => true,
                getPlatform: () => 'android',
                Plugins: {
                    FoliaAndroid: plugin,
                },
            };
            expect(isAndroidRuntime()).toBe(true);
            expect(supportsPonder()).toBe(false);
            expect(supportsScratchpad()).toBe(false);
            expect(resolveAndroidDevicePixelRatioCap()).toBe(2);
            expect(hasAndroidLocalLibraryBridge()).toBe(true);

            // Electron + Android signals simultaneously present: Electron MUST win
            const bridge = { getSettings: vi.fn() } as unknown as NonNullable<Window['electron']>;
            (window as unknown as { electron?: NonNullable<Window['electron']> }).electron = bridge;
            vi.stubEnv('VITE_ANDROID_APP', 'true');

            expect(getRuntimePlatform()).toBe('electron');
            expect(isElectronRuntime()).toBe(true);
            expect(isAndroidRuntime()).toBe(false);
            expect(supportsPonder()).toBe(true);
            expect(supportsScratchpad()).toBe(true);
            expect(resolveAndroidDevicePixelRatioCap()).toBe(3);
            expect(hasAndroidLocalLibraryBridge()).toBe(false);
        } finally {
            if (originalDpr) {
                Object.defineProperty(window, 'devicePixelRatio', originalDpr);
            }
        }
    });
});
