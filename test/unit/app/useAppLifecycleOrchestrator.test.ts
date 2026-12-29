// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import { currentTime } from '@/stores/motionSignals';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { useSettingsModalStore } from '@/stores/useSettingsModalStore';
import { useSearchNavigationStore } from '@/stores/useSearchNavigationStore';

// test/unit/app/useAppLifecycleOrchestrator.test.ts
// 验证应用生命周期编排 Hook 的同步协调器初始化与清理、旧版缓存空闲清理、
// Navidrome 收藏加载与设置弹窗关闭重载、Navidrome 开关切回本地页以及显式类型调试时钟桥接。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    initializeSyncCoordinator: vi.fn<() => () => void>(),
    cleanupLegacyLocalAudioCache: vi.fn<() => Promise<void>>(),
    whenIdle: vi.fn<(cb: () => void, timeoutMs?: number) => () => void>(),
    getNavidromeConfig: vi.fn<() => { serverUrl: string; username: string; password: string } | null>(),
    getStarred2: vi.fn<() => Promise<Array<{ id: string }>>>(),
    useProviderNotices: vi.fn(),
    useLocalLibraryAutoScan: vi.fn(),
    useAppPreferences: vi.fn(),
    useBackgroundLyricHold: vi.fn(),
    useAccountReads: vi.fn(),
    useLyricWordSegmentation: vi.fn(),
    useIcuFoliaSegmentation: vi.fn(),
    useStartupExperienceGate: vi.fn(() => ({
        isReleaseNotesOpen: false,
        closeReleaseNotes: vi.fn(),
    })),
}));

vi.mock('@/services/sync/syncCoordinator', () => ({
    initializeSyncCoordinator: mocks.initializeSyncCoordinator,
}));
vi.mock('@/services/repositories/cacheRepository', () => ({
    cleanupLegacyLocalAudioCache: mocks.cleanupLegacyLocalAudioCache,
}));
vi.mock('@/utils/whenIdle', () => ({
    whenIdle: mocks.whenIdle,
}));
vi.mock('@/services/navidromeService', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        getNavidromeConfig: mocks.getNavidromeConfig,
        navidromeApi: {
            getStarred2: mocks.getStarred2,
        },
    };
});
vi.mock('@/components/app/useProviderNotices', () => ({
    useProviderNotices: mocks.useProviderNotices,
}));
vi.mock('@/hooks/useLocalLibraryAutoScan', () => ({
    useLocalLibraryAutoScan: mocks.useLocalLibraryAutoScan,
}));
vi.mock('@/hooks/useAppPreferences', () => ({
    useAppPreferences: mocks.useAppPreferences,
}));
vi.mock('@/components/app/backgroundThrottling/useBackgroundLyricHold', () => ({
    useBackgroundLyricHold: mocks.useBackgroundLyricHold,
}));
vi.mock('@/hooks/useAccountReads', () => ({
    useAccountReads: mocks.useAccountReads,
}));
vi.mock('@/hooks/useLyricWordSegmentation', () => ({
    useLyricWordSegmentation: mocks.useLyricWordSegmentation,
}));
vi.mock('@/hooks/useIcuFoliaSegmentation', () => ({
    useIcuFoliaSegmentation: mocks.useIcuFoliaSegmentation,
}));
vi.mock('@/hooks/useStartupExperienceGate', () => ({
    useStartupExperienceGate: mocks.useStartupExperienceGate,
}));

import {
    attachCurrentTimeDebugBridge,
    useAppLifecycleOrchestrator,
    type FoliaCurrentTimeWindow,
} from '@/components/app/bootstrap/useAppLifecycleOrchestrator';

const flushMicrotasks = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
};

describe('useAppLifecycleOrchestrator', () => {
    let container: HTMLDivElement;
    let root: Root;
    let syncCleanup: ReturnType<typeof vi.fn<() => void>>;
    let idleCleanup: ReturnType<typeof vi.fn<() => void>>;
    let idleCallback: (() => void) | null;
    let latestResult: ReturnType<typeof useAppLifecycleOrchestrator> | null;
    const t = ((key: string) => key) as unknown as TFunction;

    const Probe = ({ targetWindow }: { targetWindow?: FoliaCurrentTimeWindow }) => {
        latestResult = useAppLifecycleOrchestrator({ t, targetWindow });
        return null;
    };

    beforeEach(() => {
        syncCleanup = vi.fn();
        idleCleanup = vi.fn();
        idleCallback = null;
        latestResult = null;

        mocks.initializeSyncCoordinator.mockReset().mockReturnValue(syncCleanup);
        mocks.cleanupLegacyLocalAudioCache.mockReset().mockResolvedValue(undefined);
        mocks.whenIdle.mockReset().mockImplementation((cb) => {
            idleCallback = cb;
            return idleCleanup;
        });
        mocks.getNavidromeConfig.mockReset().mockReturnValue({
            serverUrl: 'https://navidrome.example',
            username: 'tester',
            password: 'secret',
        });
        mocks.getStarred2.mockReset().mockResolvedValue([{ id: 'nd-1' }, { id: 'nd-2' }]);

        useLibraryStore.setState({
            navidromeEnabled: false,
            starredNavidromeSongIds: new Set(),
        });
        useSettingsModalStore.setState({
            settingsModalState: {
                ...useSettingsModalStore.getState().settingsModalState,
                isOpen: false,
            },
        });
        useSearchNavigationStore.setState({
            homeViewTab: 'local',
        });

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    it('initializes sync coordinator, schedules idle legacy cache cleanup, attaches typed currentTime bridge, and cleans up on unmount', async () => {
        const fakeWindow: FoliaCurrentTimeWindow = {};

        act(() => {
            root.render(createElement(Probe, { targetWindow: fakeWindow }));
        });
        await flushMicrotasks();

        expect(mocks.initializeSyncCoordinator).toHaveBeenCalledTimes(1);
        expect(mocks.whenIdle).toHaveBeenCalledTimes(1);
        expect(mocks.whenIdle).toHaveBeenCalledWith(expect.any(Function), 3000);
        expect(fakeWindow.__folia_current_time).toBe(currentTime);

        idleCallback?.();
        expect(mocks.cleanupLegacyLocalAudioCache).toHaveBeenCalledTimes(1);

        act(() => {
            root.unmount();
        });

        expect(syncCleanup).toHaveBeenCalledTimes(1);
        expect(idleCleanup).toHaveBeenCalledTimes(1);
        expect(fakeWindow.__folia_current_time).toBeUndefined();
    });

    it('loads Navidrome favorites when enabled and reloads after settings modal closes', async () => {
        useLibraryStore.setState({ navidromeEnabled: true });

        act(() => {
            root.render(createElement(Probe, { targetWindow: {} }));
        });
        await flushMicrotasks();

        expect(mocks.getStarred2).toHaveBeenCalledTimes(1);
        expect(Array.from(useLibraryStore.getState().starredNavidromeSongIds)).toEqual(['nd-1', 'nd-2']);

        mocks.getStarred2.mockResolvedValueOnce([{ id: 'nd-3' }]);

        // Open settings modal: should not trigger reload yet
        act(() => {
            useSettingsModalStore.setState({
                settingsModalState: {
                    ...useSettingsModalStore.getState().settingsModalState,
                    isOpen: true,
                },
            });
        });
        await flushMicrotasks();
        expect(mocks.getStarred2).toHaveBeenCalledTimes(1);

        // Close settings modal: should reload Navidrome favorites
        act(() => {
            useSettingsModalStore.setState({
                settingsModalState: {
                    ...useSettingsModalStore.getState().settingsModalState,
                    isOpen: false,
                },
            });
        });
        await flushMicrotasks();

        expect(mocks.getStarred2).toHaveBeenCalledTimes(2);
        expect(Array.from(useLibraryStore.getState().starredNavidromeSongIds)).toEqual(['nd-3']);
    });

    it('switches homeViewTab back to local when disabling Navidrome from the navidrome tab', async () => {
        useLibraryStore.setState({ navidromeEnabled: true });
        useSearchNavigationStore.setState({ homeViewTab: 'navidrome' });

        act(() => {
            root.render(createElement(Probe, { targetWindow: {} }));
        });
        await flushMicrotasks();

        act(() => {
            latestResult?.handleToggleNavidromeEnabled(false);
        });
        await flushMicrotasks();

        expect(useLibraryStore.getState().navidromeEnabled).toBe(false);
        expect(useSearchNavigationStore.getState().homeViewTab).toBe('local');
        expect(useLibraryStore.getState().starredNavidromeSongIds.size).toBe(0);
    });

    it('attachCurrentTimeDebugBridge leaves newer clock untouched during cleanup', () => {
        const fakeWindow: FoliaCurrentTimeWindow = {};
        const cleanup = attachCurrentTimeDebugBridge(fakeWindow, currentTime);
        expect(fakeWindow.__folia_current_time).toBe(currentTime);

        const overrideClock = { ...currentTime } as typeof currentTime;
        fakeWindow.__folia_current_time = overrideClock;
        cleanup();
        expect(fakeWindow.__folia_current_time).toBe(overrideClock);
    });
});
