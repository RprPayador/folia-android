// src/utils/playerBottomBarLayout.ts
// 全局底部基线的共享几何：播放条、歌曲卡、操作按钮、侧边面板和播放页字幕
// 原本各自写死 bottom 值，这里把用户调整产生的抬升量收敛成一处可计算的偏移量。

/** 现有 `bottom-8`，同时是偏移量的下限：用户只能往上抬，不能压得比现状更低。 */
export const PLAYER_BOTTOM_BAR_BASE_OFFSET_PX = 32;

/**
 * 字幕层原本硬编码的 `112` 减去基线 `32`，即胶囊之上要留出的净空。
 * 抽出来是为了让字幕跟着基线走，而不是继续和一个魔数绑死。
 */
export const PLAYER_BOTTOM_BAR_SUBTITLE_CLEARANCE_PX = 80;

/** 展开态胶囊的高度预留（标题行 + 48px 播放按钮行 + 进度行 + p-3），用于算上限。 */
const EXPANDED_CAPSULE_HEIGHT_PX = 132;

/**
 * 偏移量上限：胶囊顶边不越过半屏。
 * 矮视口下 `viewportHeight/2 - 胶囊高度` 可能小于基线，此时上限塌回基线，range 变成一个点。
 */
export const resolvePlayerBottomBarMaxOffset = (viewportHeightPx: number): number => {
    if (!Number.isFinite(viewportHeightPx) || viewportHeightPx <= 0) {
        return PLAYER_BOTTOM_BAR_BASE_OFFSET_PX;
    }
    return Math.max(
        PLAYER_BOTTOM_BAR_BASE_OFFSET_PX,
        Math.round(viewportHeightPx * 0.5 - EXPANDED_CAPSULE_HEIGHT_PX),
    );
};

/** 单指针按钮与方向键的默认步进幅度（px）。 */
export const PLAYER_BOTTOM_BAR_STEP_PX = 8;

/** 按住 Shift 时的粗调步进幅度（px）。 */
export const PLAYER_BOTTOM_BAR_COARSE_STEP_PX = 24;

/** 把偏移量夹进 [基线, 上限]；非有限值一律退回基线。 */
export const clampPlayerBottomBarOffset = (offsetPx: number, viewportHeightPx: number): number => {
    if (!Number.isFinite(offsetPx)) {
        return PLAYER_BOTTOM_BAR_BASE_OFFSET_PX;
    }
    const max = resolvePlayerBottomBarMaxOffset(viewportHeightPx);
    return Math.min(max, Math.max(PLAYER_BOTTOM_BAR_BASE_OFFSET_PX, Math.round(offsetPx)));
};

/** 按方向步进偏移量并钳制到当前视口允许区间；coarse 为 true 时使用粗调步长。 */
export const stepPlayerBottomBarOffset = (
    currentOffsetPx: number,
    direction: 'up' | 'down',
    viewportHeightPx: number,
    coarse = false,
): number => {
    const base = clampPlayerBottomBarOffset(currentOffsetPx, viewportHeightPx);
    const step = coarse ? PLAYER_BOTTOM_BAR_COARSE_STEP_PX : PLAYER_BOTTOM_BAR_STEP_PX;
    const next = direction === 'up' ? base + step : base - step;
    return clampPlayerBottomBarOffset(next, viewportHeightPx);
};

/** 保留组件原有底距，只叠加全局基线相对默认值的抬升量。 */
export const resolvePlayerBottomComponentBottomPx = (
    globalOffsetPx: number,
    componentBaseBottomPx: number,
): number => componentBaseBottomPx + globalOffsetPx - PLAYER_BOTTOM_BAR_BASE_OFFSET_PX;

/**
 * 字幕层的 bottom，把「控制条在不在」表达成 0..1 的连续量，好让这一段单独走 spring。
 *
 * 拖动改的是 offsetPx，要跟手；控制条出现/消失改的是 presence，要平滑。
 * 两者混在一个 spring 里的话，拖动会被阻尼拖慢，和另外三个硬跟手的组件脱节。
 *
 * presence 为 1 等同于控制条在场，0 等同于不在场，中间值是过渡中的插值。
 */
export const resolvePlayerSubtitleBottomFromPresence = (
    offsetPx: number,
    controlBarPresence: number,
    /** 胶囊的底距和它上面要留的净空：桌面 32 + 80；紧凑档（progress-bar v3）16 + 72。 */
    geometry: { baseBottomPx: number; clearancePx: number } = {
        baseBottomPx: PLAYER_BOTTOM_BAR_BASE_OFFSET_PX,
        clearancePx: PLAYER_BOTTOM_BAR_SUBTITLE_CLEARANCE_PX,
    },
): number => (
    geometry.baseBottomPx
    + controlBarPresence * (
        (offsetPx - PLAYER_BOTTOM_BAR_BASE_OFFSET_PX) + geometry.clearancePx
    )
);

/** 控制条在场时字幕离底边的距离：基线 32 加净空 80，即原来的 112。 */
export const PLAYER_SUBTITLE_BOTTOM_PX = PLAYER_BOTTOM_BAR_BASE_OFFSET_PX + PLAYER_BOTTOM_BAR_SUBTITLE_CLEARANCE_PX;

/*
 * 紧凑档（progress-bar v3）：窗口窄于 960 时，卡片的封面歌名收进胶囊左端、面板按钮或墙工具按钮挂到胶囊右端，
 * 底部只剩一颗胶囊。宽屏照旧是现在的布局。下面是这一档的几何，全是常量：位置靠 CSS 和这些数算，不量元素。
 */

/** 窄于它进紧凑档。和退出线差 32：拖着窗口在 960 附近来回，布局不会来回跳。 */
export const COMPACT_BOTTOM_LAYOUT_ENTER_BELOW_PX = 944;
/** 宽到它回桌面档。 */
export const COMPACT_BOTTOM_LAYOUT_EXIT_AT_PX = 976;
/** 第一次判断（没有上一档可依）时的分界线。 */
export const COMPACT_BOTTOM_LAYOUT_BREAKPOINT_PX = 960;
/** 紧凑档胶囊的底距：比桌面的 32 低，窄屏上竖向空间更紧。 */
export const COMPACT_CAPSULE_BASE_BOTTOM_PX = 16;
/** 收起的紧凑胶囊高度。 */
export const COMPACT_CAPSULE_HEIGHT_PX = 56;
/** 收起时字幕离胶囊顶的净空：基线 16 + 胶囊 56 + 16。 */
export const COMPACT_SUBTITLE_CLEARANCE_PX = COMPACT_CAPSULE_HEIGHT_PX + 16;
/** 挂在胶囊右端的按钮（面板按钮、墙工具按钮）缩到的直径，和胶囊里的其他按钮一样大。 */
export const COMPACT_COMPANION_SIZE_PX = 40;

export type BottomLayout = 'compact' | 'desktop';

/**
 * 按窗口宽度定底部布局，带迟滞：944–975 之间沿用上一档。prev 为空（第一次判断）时按 960 一刀切。
 */
export const resolveBottomLayout = (viewportWidthPx: number, prev: BottomLayout | null): BottomLayout => {
    if (!Number.isFinite(viewportWidthPx) || viewportWidthPx <= 0) {
        return prev ?? 'desktop';
    }
    if (prev === null) {
        return viewportWidthPx < COMPACT_BOTTOM_LAYOUT_BREAKPOINT_PX ? 'compact' : 'desktop';
    }
    if (viewportWidthPx < COMPACT_BOTTOM_LAYOUT_ENTER_BELOW_PX) return 'compact';
    if (viewportWidthPx >= COMPACT_BOTTOM_LAYOUT_EXIT_AT_PX) return 'desktop';
    return prev;
};

/**
 * 缩放舞台上要给字幕层的底栏偏移量，让控制条在场时字幕离框底的距离是 distancePx（框内像素）。
 * 预览把整页按 scale 缩小画进框里，而盖在上面的底栏（Theme Park 的歌曲卡）不缩小：
 * 舞台上的 112 缩到框里只剩 112 × scale，字幕就落到底栏后面，所以那里由预览自己给出框内的距离。
 * 没有底栏的预览（歌词样式窗口）取 112 × 放大前的缩放比例，字幕停在不放大时的位置。
 * belowBoxPx 是舞台底边被裁在框底之下的那一截（框内像素），放大裁切时字幕要多抬这么多。
 */
export const resolveUnscaledSubtitleBarOffset = (scale: number, belowBoxPx = 0, distancePx = PLAYER_SUBTITLE_BOTTOM_PX): number => (
    (distancePx + belowBoxPx) / scale
    - PLAYER_BOTTOM_BAR_SUBTITLE_CLEARANCE_PX
);

/*
 * Android 播放页多形态字幕安全区几何：
 * - fullscreen 态：HUD 展开时抬升至底部多行控件上方并保留清晰净空；HUD 闲置隐藏后回落至底部安全区上方。
 * - split-landscape 态：右侧歌词区下方无底栏控件，字幕停在底部安全区基线。
 * - tabletop 态：由 android.css 锚定在折叠铰链上方，此处不施加额外底栏抬升。
 */

export type AndroidPlayerStageMode = 'fullscreen' | 'split-landscape' | 'tabletop';

export interface AndroidPlayerHudLayout {
    stage: AndroidPlayerStageMode;
    hudVisible: boolean;
    /** 底部交互控件区（自视口底边算起，含 safe-bottom，不含顶部透明 scrim 留白）占用的高度（px）。 */
    footerOccupiedHeightPx: number;
    safeTopPx: number;
    safeBottomPx: number;
    viewportHeightPx: number;
    isPhoneLandscape: boolean;
    isTablet: boolean;
}

export interface AndroidSubtitleGeometry {
    baseBottomPx: number;
    clearancePx: number;
    isHudPresent: boolean;
}

/** Android 播放页 HUD 隐藏或分屏右侧无底栏时，字幕离底部安全区的基线留白（px）。 */
export const ANDROID_SUBTITLE_IDLE_BOTTOM_GAP_PX = 20;
/** Android 全屏竖屏/平板 HUD 展开时，字幕位于底部控件顶边之上的视觉净空（px）。 */
export const ANDROID_SUBTITLE_HUD_CLEARANCE_PX = 16;
/** Android 手机横屏 HUD 展开时，字幕位于底部紧凑控件顶边之上的视觉净空（px）。 */
export const ANDROID_PHONE_LANDSCAPE_SUBTITLE_CLEARANCE_PX = 12;
/** 手机横屏顶部栏估算高度（不含 safeTop，px），用于评估剩余舞台净高。 */
const ANDROID_PHONE_LANDSCAPE_HEADER_HEIGHT_PX = 60;
/** 手机横屏 HUD 展开时，同时容纳主歌词与译文字幕所需的最小剩余净高（px）；低于该值则淡出字幕让位。 */
export const ANDROID_SUBTITLE_MIN_LANDSCAPE_STAGE_HEIGHT_PX = 240;

/** 首帧测量完成前各形态底部控件高度兜底值（不含 safeBottom，px），避免首帧跳动。 */
export const ANDROID_HUD_FALLBACK_FOOTER_HEIGHT_PX = {
    phonePortrait: 228,
    phoneLandscape: 110,
    tablet: 236,
} as const;

const sanitizeNonNegativePx = (value: number): number => (
    Number.isFinite(value) && value > 0 ? value : 0
);

/** 计算 Android 全屏 HUD 底部控件在首帧测量前的兜底占用高度（含 safeBottomPx）。 */
export const resolveAndroidHudFallbackFooterHeightPx = ({
    isTablet,
    isPhoneLandscape,
    safeBottomPx,
}: {
    isTablet: boolean;
    isPhoneLandscape: boolean;
    safeBottomPx: number;
}): number => {
    const safeBottom = sanitizeNonNegativePx(safeBottomPx);
    if (isTablet) return ANDROID_HUD_FALLBACK_FOOTER_HEIGHT_PX.tablet + safeBottom;
    if (isPhoneLandscape) return ANDROID_HUD_FALLBACK_FOOTER_HEIGHT_PX.phoneLandscape + safeBottom;
    return ANDROID_HUD_FALLBACK_FOOTER_HEIGHT_PX.phonePortrait + safeBottom;
};

/** 计算 Android 播放页字幕层的基线底距、HUD 净空与是否处于 HUD 在场态。 */
export const resolveAndroidSubtitleGeometry = (hud: AndroidPlayerHudLayout): AndroidSubtitleGeometry => {
    const safeBottom = sanitizeNonNegativePx(hud.safeBottomPx);
    const baseBottomPx = Math.round(safeBottom + ANDROID_SUBTITLE_IDLE_BOTTOM_GAP_PX);

    if (hud.stage !== 'fullscreen') {
        return {
            baseBottomPx,
            clearancePx: 0,
            isHudPresent: false,
        };
    }

    const fallbackFooter = resolveAndroidHudFallbackFooterHeightPx({
        isTablet: hud.isTablet,
        isPhoneLandscape: hud.isPhoneLandscape,
        safeBottomPx: safeBottom,
    });
    const footerOccupied = Number.isFinite(hud.footerOccupiedHeightPx) && hud.footerOccupiedHeightPx > 0
        ? hud.footerOccupiedHeightPx
        : fallbackFooter;
    const visualGap = hud.isPhoneLandscape
        ? ANDROID_PHONE_LANDSCAPE_SUBTITLE_CLEARANCE_PX
        : ANDROID_SUBTITLE_HUD_CLEARANCE_PX;
    const targetVisibleBottomPx = Math.max(baseBottomPx, Math.round(footerOccupied + visualGap));

    return {
        baseBottomPx,
        clearancePx: Math.max(0, targetVisibleBottomPx - baseBottomPx),
        isHudPresent: hud.hudVisible,
    };
};

/**
 * 极矮横屏且 Android 全屏 HUD 展开时，扣除顶部栏与底部控件后不足以同时容纳主歌词与译文字幕，
 * 字幕平滑淡出让位；HUD 隐藏或非全屏横屏时恢复显示。
 */
export const shouldAndroidSubtitleYieldToHud = (hud: AndroidPlayerHudLayout | null): boolean => {
    if (!hud || hud.stage !== 'fullscreen' || !hud.hudVisible || !hud.isPhoneLandscape) {
        return false;
    }
    if (!Number.isFinite(hud.viewportHeightPx) || hud.viewportHeightPx <= 0) {
        return false;
    }
    const safeTop = sanitizeNonNegativePx(hud.safeTopPx);
    const safeBottom = sanitizeNonNegativePx(hud.safeBottomPx);
    const fallbackFooter = resolveAndroidHudFallbackFooterHeightPx({
        isTablet: hud.isTablet,
        isPhoneLandscape: hud.isPhoneLandscape,
        safeBottomPx: safeBottom,
    });
    const footerOccupied = Number.isFinite(hud.footerOccupiedHeightPx) && hud.footerOccupiedHeightPx > 0
        ? hud.footerOccupiedHeightPx
        : fallbackFooter;
    const remainingStageHeightPx = hud.viewportHeightPx
        - (safeTop + ANDROID_PHONE_LANDSCAPE_HEADER_HEIGHT_PX)
        - (footerOccupied + ANDROID_PHONE_LANDSCAPE_SUBTITLE_CLEARANCE_PX);
    return remainingStageHeightPx < ANDROID_SUBTITLE_MIN_LANDSCAPE_STAGE_HEIGHT_PX;
};
