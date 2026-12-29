// src/mods/runtime/foliumHostGate.ts
// 主窗口 Folium 模组宿主挂载判定（无运行时依赖，供 App.tsx 懒加载门控与单测复用）。

/**
 * 判定主窗口是否需要挂载 Folium 宿主桥接组件：
 * 仅在非 Android 运行时且 Electron 模组桥接可用时挂载，避免 Android 与无桥接 Web 产生多余订阅与逐帧监听。
 */
export const shouldMountFoliumMainWindowHost = (
    isAndroidRuntime: boolean,
    hasModsBridge: boolean,
): boolean => !isAndroidRuntime && hasModsBridge;
