// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    getAndroidNativePlugin,
    getElectronBridge,
    getRuntimePlatform,
    hasElectronMethod,
    isAndroidRuntime,
    isCapacitorNativeAndroid,
    isElectronRuntime,
    isWebRuntime,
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
        expect(isElectronRuntime()).toBe(false);
        expect(isAndroidRuntime()).toBe(false);
        expect(isCapacitorNativeAndroid()).toBe(false);
        expect(getRuntimePlatform()).toBe('web');
        expect(isWebRuntime()).toBe(true);
        expect(getAndroidNativePlugin()).toBeNull();
    });
});
