import React from 'react';
import type { Theme } from '@/types';
import { useFoliumHostBridge } from './hostBridge';
import { useFoliumHostActions, type FoliumAppActions } from './hostActions';
import { useFoliumAnimationIntensity } from './visualizer/hostAnimationIntensity';

// src/mods/runtime/FoliumMainWindowHost.tsx
// 集中承载主窗口 Folium 模组宿主桥接 Hook，仅在非 Android 且存在 window.electron.mods 桥接时挂载。

/**
 * 判定主窗口是否需要挂载 Folium 宿主桥接组件：
 * 仅在非 Android 运行时且 Electron 模组桥接可用时挂载，避免 Android 与无桥接 Web 产生多余订阅与逐帧监听。
 */
export const shouldMountFoliumMainWindowHost = (
    isAndroidRuntime: boolean,
    hasModsBridge: boolean,
): boolean => !isAndroidRuntime && hasModsBridge;

export interface FoliumMainWindowHostProps {
    theme: Theme;
    isDaylight: boolean;
    setTheme: (theme: Theme) => void;
    actions: FoliumAppActions;
}

const FoliumMainWindowHost: React.FC<FoliumMainWindowHostProps> = ({
    theme,
    isDaylight,
    setTheme,
    actions,
}) => {
    useFoliumHostBridge(theme, isDaylight);
    useFoliumAnimationIntensity(theme, setTheme);
    useFoliumHostActions(actions);
    return null;
};

export default FoliumMainWindowHost;
