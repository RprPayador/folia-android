import { useCallback, useEffect, useRef } from 'react';
import type { TFunction } from 'i18next';
import { useShallow } from 'zustand/react/shallow';
import { useProviderNotices } from '../useProviderNotices';
import { useBackgroundLyricHold } from '../backgroundThrottling/useBackgroundLyricHold';
import { useBackgroundLyricHoldStore } from '../backgroundThrottling/backgroundLyricHoldStore';
import { useStartupExperienceGate } from '../../../hooks/useStartupExperienceGate';
import { useLocalLibraryAutoScan } from '../../../hooks/useLocalLibraryAutoScan';
import { useAppPreferences } from '../../../hooks/useAppPreferences';
import { useAccountReads } from '../../../hooks/useAccountReads';
import { useLyricWordSegmentation } from '../../../hooks/useLyricWordSegmentation';
import { useIcuFoliaSegmentation } from '../../../hooks/useIcuFoliaSegmentation';
import { initializeSyncCoordinator } from '../../../services/sync/syncCoordinator';
import { cleanupLegacyLocalAudioCache } from '../../../services/repositories/cacheRepository';
import { whenIdle } from '../../../utils/whenIdle';
import { currentTime } from '../../../stores/motionSignals';
import { useLibraryStore } from '../../../stores/useLibraryStore';
import { useSettingsModalStore } from '../../../stores/useSettingsModalStore';
import { useSearchNavigationStore } from '../../../stores/useSearchNavigationStore';
import { useVisualizerSettingsStore } from '../../../stores/useVisualizerSettingsStore';

// src/components/app/bootstrap/useAppLifecycleOrchestrator.ts
// 应用根级生命周期与全局同步编排 Hook：接管同步协调器初始化、旧版音频缓存空闲清理、
// Navidrome 收藏加载与设置关闭重载、显式类型的调试时间桥接以及全局后台副效应。

export type CurrentTimeMotionSignal = typeof currentTime;

export interface FoliaCurrentTimeWindow {
    __folia_current_time?: CurrentTimeMotionSignal;
}

/** 将全局播放时间 MotionValue 以显式类型挂载到目标窗口对象，并在卸载时安全清理。 */
export const attachCurrentTimeDebugBridge = (
    targetWindow: FoliaCurrentTimeWindow | undefined,
    clock: CurrentTimeMotionSignal,
): (() => void) => {
    if (!targetWindow) {
        return () => undefined;
    }
    targetWindow.__folia_current_time = clock;
    return () => {
        if (targetWindow.__folia_current_time === clock) {
            targetWindow.__folia_current_time = undefined;
        }
    };
};

export interface UseAppLifecycleOrchestratorOptions {
    t: TFunction;
    targetWindow?: FoliaCurrentTimeWindow;
}

export const useAppLifecycleOrchestrator = ({
    t,
    targetWindow,
}: UseAppLifecycleOrchestratorOptions) => {
    const {
        navidromeEnabled,
        setNavidromeEnabledState,
        starredNavidromeSongIds,
        setStarredNavidromeSongIds,
    } = useLibraryStore(useShallow(state => ({
        navidromeEnabled: state.navidromeEnabled,
        setNavidromeEnabledState: state.setNavidromeEnabledState,
        starredNavidromeSongIds: state.starredNavidromeSongIds,
        setStarredNavidromeSongIds: state.setStarredNavidromeSongIds,
    })));
    const isSettingsModalOpen = useSettingsModalStore(state => state.settingsModalState.isOpen);
    const homeViewTab = useSearchNavigationStore(state => state.homeViewTab);
    const setHomeViewTab = useSearchNavigationStore(state => state.setHomeViewTab);
    const visualizerMode = useVisualizerSettingsStore(state => state.visualizerMode);

    useProviderNotices(t);
    // Watches the imported local folders and rescans them when their contents change.
    useLocalLibraryAutoScan();
    useAppPreferences();
    useBackgroundLyricHold();
    useAccountReads();
    // Loads the playing song's saved word segmentation into the store the lyric setter reads.
    useLyricWordSegmentation();
    // Loads icu-folia, the default word segmenter, once a word-based mode shows Chinese or Japanese.
    useIcuFoliaSegmentation(visualizerMode);

    // The app.overlay mod layers read the same lyric clock and line the hold keeps still: paused with it.
    const backgroundLyricHeld = useBackgroundLyricHoldStore(state => state.held);
    const startupExperience = useStartupExperienceGate();

    useEffect(() => initializeSyncCoordinator(), []);
    useEffect(() => whenIdle(() => {
        void cleanupLegacyLocalAudioCache().catch(() => undefined);
    }, 3000), []);

    const loadNavidromeFavorites = useCallback(async () => {
        if (!navidromeEnabled) {
            setStarredNavidromeSongIds(new Set());
            return;
        }

        const { getNavidromeConfig, navidromeApi } = await import('../../../services/navidromeService');
        const config = getNavidromeConfig();
        if (!config) return;

        try {
            const songs = await navidromeApi.getStarred2(config);
            setStarredNavidromeSongIds(new Set(songs.map(song => song.id)));
        } catch (error) {
            console.warn('[App] Failed to load Navidrome favorites:', error);
        }
    }, [navidromeEnabled, setStarredNavidromeSongIds]);

    useEffect(() => {
        void loadNavidromeFavorites();
    }, [loadNavidromeFavorites]);

    const prevSettingsOpenRef = useRef(false);
    useEffect(() => {
        if (!isSettingsModalOpen && prevSettingsOpenRef.current && navidromeEnabled) {
            void loadNavidromeFavorites();
        }
        prevSettingsOpenRef.current = isSettingsModalOpen;
    }, [isSettingsModalOpen, navidromeEnabled, loadNavidromeFavorites]);

    useEffect(() => {
        const hostWindow: FoliaCurrentTimeWindow | undefined = targetWindow
            ?? (typeof window !== 'undefined' ? (window as unknown as FoliaCurrentTimeWindow) : undefined);
        return attachCurrentTimeDebugBridge(hostWindow, currentTime);
    }, [targetWindow]);

    const handleToggleNavidromeEnabled = useCallback((enabled: boolean) => {
        setNavidromeEnabledState(enabled);
        if (!enabled && homeViewTab === 'navidrome') {
            setHomeViewTab('local');
        }
    }, [homeViewTab, setHomeViewTab, setNavidromeEnabledState]);

    return {
        navidromeEnabled,
        starredNavidromeSongIds,
        isSettingsModalOpen,
        backgroundLyricHeld,
        startupExperience,
        loadNavidromeFavorites,
        handleToggleNavidromeEnabled,
    };
};
