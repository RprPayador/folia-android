import { create } from 'zustand';
import { readStoredString, setStoredBoolean } from '../../../stores/storagePrimitives';

// src/library/suites/bravais/bravaisTiltStore.ts
// 「倾斜拼贴」总开关：bravais 的整层倾斜（bravaisTilt 的 resolveBravaisTiltDeg）与海报里斜着贴的封面、胶带、标签、
// 标题词（bravaisAlbumPoster.css / bravaisPoster.css 的 --bravais-tilt）都由它管。默认开；关掉后拼贴的构图（斜边、
// 网纹、色块）原样保留，只是所有旋转归零。开关的入口在墙上工具面板的「墙面外观」里（BravaisStageChrome）。
// 状态放在 suite 里而不是 src/stores/useLibraryWallLookStore：这一项只管 bravais 自己的墙，suite 之外没有别的界面读它。
// 读写走 src/stores/storagePrimitives（D508：不直接碰 localStorage），键名与 useLibraryWallLookStore 的同族
// （library_wall_*）：以后要并进那个 store 时键不变、用户的选择不丢。只认 'false' 为关，没有存过就是开。
//
// @note 这个键还没登记进 dev/dedicatus/storageKeys.mjs（D507），也不在 appearanceDestinations.mjs（D511）里：
// 两个文件都不在本次改动的范围内。登记时按 collectionTilt 那一条同样的理由不进外观配置导入导出
// （OBS 页面没有这面墙）。

const BRAVAIS_TILT_ENABLED_KEY = 'library_wall_tilt_enabled';

export type BravaisTiltState = {
    /** 倾斜拼贴开着没有（默认开；只认 'false' 为关）。 */
    enabled: boolean;
    setEnabled: (enabled: boolean) => void;
};

export const useBravaisTiltStore = create<BravaisTiltState>(set => ({
    enabled: readStoredString(BRAVAIS_TILT_ENABLED_KEY) !== 'false',
    setEnabled: (enabled) => {
        setStoredBoolean(BRAVAIS_TILT_ENABLED_KEY, enabled);
        set({ enabled });
    },
}));
