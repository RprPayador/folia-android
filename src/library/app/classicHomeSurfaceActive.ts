import { useAndroidUiStore } from '../../components/android/androidUiStore';
import { isAndroidRuntime } from '../../platform/runtime';

// src/library/app/classicHomeSurfaceActive.ts
// 「当前是桌面/经典主页（而非 Android 默认触控主页）」的唯一判断：
// 非 Android 运行时恒为真；Android 运行时仅在用户主动切入经典视图（useClassicGrid === true）时为真。
// 与 Home.tsx、App.tsx、gridLibraryActive、bravaisLibraryActive、HomePage 及设置搜索共口径。

export type ClassicHomeSurfaceContext = {
    isAndroid?: boolean;
    useClassicGrid?: boolean;
};

/** 纯规则：非 Android 或已切入经典视图时，桌面/经典主页处于活跃状态。 */
export const resolveClassicHomeSurfaceActive = (
    isAndroid: boolean,
    useClassicGrid: boolean,
): boolean => !isAndroid || useClassicGrid;

/** 此刻桌面/经典主页是否活跃（非响应式；允许传入上下文覆盖，供设置搜索与命令面板使用）。 */
export const isClassicHomeSurfaceActive = (context?: ClassicHomeSurfaceContext): boolean => {
    const isAndroid = context?.isAndroid ?? isAndroidRuntime();
    const useClassicGrid = context?.useClassicGrid ?? useAndroidUiStore.getState().useClassicGrid;
    return resolveClassicHomeSurfaceActive(isAndroid, useClassicGrid);
};

/** 桌面/经典主页是否活跃（响应式；设置页可传入 SettingsPageContext.isAndroid）。 */
export const useIsClassicHomeSurfaceActive = (isAndroid?: boolean): boolean => {
    const useClassicGrid = useAndroidUiStore(state => state.useClassicGrid);
    const resolvedIsAndroid = isAndroid ?? isAndroidRuntime();
    return resolveClassicHomeSurfaceActive(resolvedIsAndroid, useClassicGrid);
};
