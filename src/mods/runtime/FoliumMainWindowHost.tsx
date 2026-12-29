import React from 'react';
import type { Theme } from '@/types';
import { useFoliumHostBridge } from './hostBridge';
import { useFoliumHostActions, type FoliumAppActions } from './hostActions';
import { useFoliumAnimationIntensity } from './visualizer/hostAnimationIntensity';
export { shouldMountFoliumMainWindowHost } from './foliumHostGate';

// src/mods/runtime/FoliumMainWindowHost.tsx
// 集中承载主窗口 Folium 模组宿主桥接 Hook，仅在非 Android 且存在 window.electron.mods 桥接时挂载。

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
