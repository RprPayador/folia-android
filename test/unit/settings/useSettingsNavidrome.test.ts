// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NavidromeConfig, NavidromeServerProfile } from '../../../src/types/navidrome';

// Unit tests for useSettingsNavidrome: initial load, connection test, epoch concurrency guard, preset restore, and toggle.

const mockNavidromeService = vi.hoisted(() => ({
    clearNavidromeConfig: vi.fn(),
    dismissNavidromeServerPreset: vi.fn(),
    getCachedNavidromeServerProfile: vi.fn<() => NavidromeServerProfile | null>(() => null),
    getNavidromeConfig: vi.fn<() => NavidromeConfig | null>(() => null),
    getNavidromeConfigOrigin: vi.fn<() => 'manual' | 'server' | null>(() => null),
    hashPassword: vi.fn((pwd: string) => `hash:${pwd}`),
    isSameNavidromeServerIdentity: vi.fn(() => false),
    navidromeApi: {
        pingDetailed: vi.fn(),
    },
    refreshNavidromeServerProfile: vi.fn<() => Promise<NavidromeServerProfile | null>>(),
    saveNavidromeConfig: vi.fn(),
    setNavidromeEnabled: vi.fn(),
    toNavidromeErrorInfo: vi.fn((error: unknown, stage: string) => ({
        code: 'network',
        stage,
        message: String(error),
    })),
}));

const mockPresetService = vi.hoisted(() => ({
    fetchNavidromeServerPreset: vi.fn<() => Promise<NavidromeConfig | null>>(),
    markNavidromeConfigAsPresetIfMatching: vi.fn<() => Promise<boolean>>(),
    restoreNavidromeServerPreset: vi.fn<() => Promise<NavidromeConfig | null>>(),
}));

const mockInvalidateSearchCache = vi.hoisted(() => vi.fn());
const mockSetNavidromeEnabledState = vi.hoisted(() => vi.fn());
const mockLibraryState = vi.hoisted(() => ({ navidromeEnabled: false }));

vi.mock('../../../src/services/navidromeService', () => mockNavidromeService);
vi.mock('../../../src/services/navidromeServerPreset', () => mockPresetService);
vi.mock('../../../src/stores/useSearchNavigationStore', () => ({
    useSearchNavigationStore: {
        getState: () => ({
            invalidateSearchCache: mockInvalidateSearchCache,
        }),
    },
}));
vi.mock('../../../src/stores/useLibraryStore', () => ({
    setNavidromeEnabledState: mockSetNavidromeEnabledState,
    useLibraryStore: (selector: (state: typeof mockLibraryState) => unknown) => selector(mockLibraryState),
}));

import { useSettingsNavidrome } from '../../../src/components/modal/settings/hooks/useSettingsNavidrome';

type HookResult = ReturnType<typeof useSettingsNavidrome>;

const createDeferred = <T,>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const makeServerProfile = (serverVersion: string): NavidromeServerProfile => ({
    fetchedAt: 1700000000000,
    serverType: 'navidrome',
    serverVersion,
    apiVersion: '1.16.1',
    openSubsonic: true,
    openSubsonicExtensions: [],
    capabilities: {
        openSubsonic: true,
        extensionVersions: {},
        supportsApiKeyAuthentication: false,
        supportsFormPost: false,
        supportsPlaybackReport: true,
        supportsSongLyrics: true,
        supportsTranscoding: true,
    },
    user: null,
    musicFolders: [],
    license: null,
});

describe('useSettingsNavidrome', () => {
    let host: HTMLDivElement | null = null;
    let root: Root | null = null;
    let latest: HookResult | null = null;

    const mountHook = async (onToggleNavidrome?: (enabled: boolean) => void) => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        const Harness: React.FC = () => {
            latest = useSettingsNavidrome(onToggleNavidrome);
            return null;
        };

        await act(async () => {
            root?.render(React.createElement(Harness));
            await Promise.resolve();
        });
    };

    const getLatest = (): HookResult => {
        if (!latest) {
            throw new Error('Hook did not mount');
        }
        return latest;
    };

    beforeEach(() => {
        vi.clearAllMocks();
        mockLibraryState.navidromeEnabled = false;
        mockNavidromeService.getNavidromeConfig.mockReturnValue(null);
        mockNavidromeService.getCachedNavidromeServerProfile.mockReturnValue(null);
        mockNavidromeService.getNavidromeConfigOrigin.mockReturnValue(null);
        mockNavidromeService.isSameNavidromeServerIdentity.mockReturnValue(false);
        mockNavidromeService.refreshNavidromeServerProfile.mockResolvedValue(null);
        mockPresetService.fetchNavidromeServerPreset.mockResolvedValue(null);
        mockPresetService.markNavidromeConfigAsPresetIfMatching.mockResolvedValue(false);
        mockPresetService.restoreNavidromeServerPreset.mockResolvedValue(null);
    });

    afterEach(async () => {
        if (root) {
            await act(async () => {
                root?.unmount();
            });
            root = null;
        }
        host?.remove();
        host = null;
        latest = null;
    });

    it('loads existing saved config and detects Docker preset availability on mount', async () => {
        const profile = makeServerProfile('0.53.3');
        mockNavidromeService.getNavidromeConfig.mockReturnValue({
            serverUrl: 'https://music.example.com',
            username: 'alice',
            passwordHash: 'hash:secret',
        });
        mockNavidromeService.getCachedNavidromeServerProfile.mockReturnValue(profile);
        mockNavidromeService.getNavidromeConfigOrigin.mockReturnValue('manual');
        mockPresetService.fetchNavidromeServerPreset.mockResolvedValue({
            serverUrl: 'https://preset.example.com',
            username: 'preset-user',
            passwordHash: 'hash:preset',
        });

        await mountHook();

        const state = getLatest();
        expect(state.navidromeUrl).toBe('https://music.example.com');
        expect(state.navidromeUsername).toBe('alice');
        expect(state.navidromeConfigured).toBe(true);
        expect(state.navidromeServerProfile).toEqual(profile);
        expect(state.navidromeUsesPreset).toBe(false);
        expect(state.navidromeCanRestorePreset).toBe(true);
    });

    it('marks test status as failed when required fields are missing', async () => {
        await mountHook();

        await act(async () => {
            await getLatest().testNavidromeConnection();
        });

        expect(getLatest().navidromeTestStatus).toBe('failed');
        expect(getLatest().navidromeTestError).toBeNull();
        expect(mockNavidromeService.navidromeApi.pingDetailed).not.toHaveBeenCalled();
    });

    it('saves config, refreshes profile, and marks preset when connection test succeeds', async () => {
        const profile = makeServerProfile('0.54.0');
        mockNavidromeService.navidromeApi.pingDetailed.mockResolvedValue({ ok: true });
        mockNavidromeService.refreshNavidromeServerProfile.mockResolvedValue(profile);
        mockPresetService.markNavidromeConfigAsPresetIfMatching.mockResolvedValue(true);

        await mountHook();

        await act(async () => {
            getLatest().setNavidromeUrl('https://demo.example.com/');
            getLatest().setNavidromeUsername('bob');
            getLatest().setNavidromePassword('hunter2');
        });

        await act(async () => {
            await getLatest().testNavidromeConnection();
            await Promise.resolve();
        });

        const expectedConfig: NavidromeConfig = {
            serverUrl: 'https://demo.example.com',
            username: 'bob',
            passwordHash: 'hash:hunter2',
        };
        expect(mockNavidromeService.saveNavidromeConfig).toHaveBeenCalledWith(expectedConfig);
        expect(mockInvalidateSearchCache).toHaveBeenCalledWith('navidrome');
        expect(getLatest().navidromeConfigured).toBe(true);
        expect(getLatest().navidromeTestStatus).toBe('success');
        expect(getLatest().navidromeServerProfile).toEqual(profile);
        expect(getLatest().navidromeUsesPreset).toBe(true);
    });

    it('ignores stale ping and profile responses after handleClearNavidrome advances epoch', async () => {
        const pingDeferred = createDeferred<{ ok: boolean }>();
        mockNavidromeService.navidromeApi.pingDetailed.mockReturnValue(pingDeferred.promise);

        await mountHook();

        await act(async () => {
            getLatest().setNavidromeUrl('https://slow.example.com');
            getLatest().setNavidromeUsername('bob');
            getLatest().setNavidromePassword('secret');
        });

        let testPromise: Promise<void> | null = null;
        await act(async () => {
            testPromise = getLatest().testNavidromeConnection();
            await Promise.resolve();
        });

        expect(getLatest().navidromeTestStatus).toBe('testing');

        await act(async () => {
            getLatest().handleClearNavidrome();
        });

        expect(mockNavidromeService.clearNavidromeConfig).toHaveBeenCalledTimes(1);
        expect(mockNavidromeService.dismissNavidromeServerPreset).toHaveBeenCalledTimes(1);
        expect(getLatest().navidromeTestStatus).toBe('idle');
        expect(getLatest().navidromeConfigured).toBe(false);

        await act(async () => {
            pingDeferred.resolve({ ok: true });
            await testPromise;
        });

        // Stale ping response from previous epoch must not save config or flip state back.
        expect(mockNavidromeService.saveNavidromeConfig).not.toHaveBeenCalled();
        expect(getLatest().navidromeConfigured).toBe(false);
        expect(getLatest().navidromeTestStatus).toBe('idle');
    });

    it('restores Docker preset and handles restore failure cleanly', async () => {
        mockPresetService.restoreNavidromeServerPreset.mockResolvedValueOnce(null);

        await mountHook();

        await act(async () => {
            await getLatest().handleRestoreNavidromePreset();
        });
        expect(getLatest().navidromeRestoreFailed).toBe(true);
        expect(getLatest().navidromeRestoring).toBe(false);

        const presetConfig: NavidromeConfig = {
            serverUrl: 'https://docker-preset.local',
            username: 'docker',
            passwordHash: 'hash:docker',
        };
        mockPresetService.restoreNavidromeServerPreset.mockResolvedValueOnce(presetConfig);

        await act(async () => {
            await getLatest().handleRestoreNavidromePreset();
            await Promise.resolve();
        });

        expect(getLatest().navidromeRestoreFailed).toBe(false);
        expect(getLatest().navidromeUrl).toBe('https://docker-preset.local');
        expect(getLatest().navidromeUsername).toBe('docker');
        expect(getLatest().navidromePassword).toBe('');
        expect(getLatest().navidromeConfigured).toBe(true);
        expect(getLatest().navidromeUsesPreset).toBe(true);
    });

    it('propagates toggle enabled to service, library store, and optional callback', async () => {
        const onToggle = vi.fn();
        await mountHook(onToggle);

        await act(async () => {
            getLatest().handleToggleNavidromeEnabled(true);
        });

        expect(mockNavidromeService.setNavidromeEnabled).toHaveBeenCalledWith(true);
        expect(mockSetNavidromeEnabledState).toHaveBeenCalledWith(true);
        expect(onToggle).toHaveBeenCalledWith(true);
    });
});
