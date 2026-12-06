import { create } from 'zustand';

// src/library/suites/bravais/bravaisTiltStore.ts
// 「倾斜拼贴」总开关：bravais 的整层倾斜（bravaisTilt 的 resolveBravaisTiltDeg）与海报里斜着贴的封面、胶带、标签、
// 标题词（bravaisAlbumPoster.css / bravaisPoster.css 的 --bravais-tilt）都由它管。默认开；关掉后拼贴的构图（斜边、
// 网纹、色块）原样保留，只是所有旋转归零。开关的入口在墙上工具面板的「墙面外观」里（BravaisStageChrome）。
// 状态放在 suite 里而不是 src/stores/useLibraryWallLookStore：这一项只管 bravais 自己的墙，suite 之外没有别的界面读它。
// 读写沿用邻居 store 的本地包装（参数是变量），键名与 useLibraryWallLookStore 的同族（library_wall_*）：
// 以后要并进那个 store 时键不变、用户的选择不丢。
//
// @note 这个键还没登记进 dev/dedicatus/storageKeys.mjs（D507），也不在 appearanceDestinations.mjs（D511）里：
// 两个文件都不在本次改动的范围内。登记时按 collectionTilt 那一条同样的理由不进外观配置导入导出
// （OBS 页面没有这面墙）。

const BRAVAIS_TILT_ENABLED_KEY = 'library_wall_tilt_enabled';

const readStored = (key: string): string | null => {
    if (typeof window === 'undefined') return null;
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
};

const writeStored = (key: string, value: string) => {
    if (typeof window === 'undefined') return;
    try {
        localStorage.setItem(key, value);
    } catch {
        // 存储不可用（隐私模式、配额满）：本次会话照常用内存里的值。
    }
};

export type BravaisTiltState = {
    /** 倾斜拼贴开着没有（默认开；只认 'false' 为关）。 */
    enabled: boolean;
    setEnabled: (enabled: boolean) => void;
};

export const useBravaisTiltStore = create<BravaisTiltState>(set => ({
    enabled: readStored(BRAVAIS_TILT_ENABLED_KEY) !== 'false',
    setEnabled: (enabled) => {
        const value = Boolean(enabled);
        writeStored(BRAVAIS_TILT_ENABLED_KEY, String(value));
        set({ enabled: value });
    },
}));
