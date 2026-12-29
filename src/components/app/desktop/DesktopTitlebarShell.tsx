import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { Lock, LockOpen } from 'lucide-react';
import TitlebarDragZone from '../../TitlebarDragZone';
import WindowControls from '../../WindowControls';
import ClickThroughMediaControls from '../ClickThroughMediaControls';
import ClickThroughPinButton from '../ClickThroughPinButton';
import type { TransportButtonAction } from '../playback/bridges/useTransportCommandRefs';
import { usePlayerChromeSettingsStore } from '../../../stores/usePlayerChromeSettingsStore';
import { useNativeTrafficLights } from '../../../hooks/useNativeTrafficLights';
import { useDesktopSettingsStore } from '../../../stores/useDesktopSettingsStore';
import { getElectronBridge, getElectronMethod, hasElectronMethod } from '../../../platform/runtime';
import { resolveUiZoomFactor } from '../../../utils/uiZoom';
import {
    CLICK_THROUGH_MEDIA_CONTROLS_GAP,
    CLICK_THROUGH_PIN_BUTTON_WIDTH,
    CLICK_THROUGH_UNLOCK_BUTTON_GAP,
    CLICK_THROUGH_UNLOCK_BUTTON_WIDTH,
    nativeTrafficLightsReservedWidth,
    resolveWindowControlsExtent,
} from '../../../utils/clickThroughUnlockHotspot';

// src/components/app/desktop/DesktopTitlebarShell.tsx
// 桌面端 Electron 窗口自绘标题栏、系统红绿灯联动与点击穿透控制壳层；仅在 Electron 窗口下按需懒加载。

export interface DesktopTitlebarShellProps {
    hideFullscreenButton: boolean;
    usesCustomWindowChrome: boolean;
    useCustomWindowRadius: boolean;
    isPlayerView: boolean;
    isTitlebarRevealed: boolean;
    alwaysShowMainWindowTitlebar: boolean;
    isMainWindowClickThroughEnabled: boolean;
    showMainWindowClickThroughToggle: boolean;
    onToggleMainWindowClickThrough: () => void;
    onClickThroughTransportAction: (action: TransportButtonAction) => void;
    isDaylight: boolean;
    onNativeTrafficLightsChange: (active: boolean) => void;
}

const DesktopTitlebarShell: React.FC<DesktopTitlebarShellProps> = ({
    hideFullscreenButton,
    usesCustomWindowChrome,
    useCustomWindowRadius,
    isPlayerView,
    isTitlebarRevealed,
    alwaysShowMainWindowTitlebar,
    isMainWindowClickThroughEnabled,
    showMainWindowClickThroughToggle,
    onToggleMainWindowClickThrough,
    onClickThroughTransportAction,
    isDaylight,
    onNativeTrafficLightsChange,
}) => {
    const { t } = useTranslation();
    const hasFullscreenTitlebarButton = !hideFullscreenButton;
    const playerHeaderBlur = usePlayerChromeSettingsStore(state => state.playerHeaderBlur);
    // 窗口按钮靠左时，锁和切歌按钮照镜像排在它们右边，离窗口左缘的距离与靠右时离右缘的一样。
    const titlebarSide = usePlayerChromeSettingsStore(state => state.titlebarSide);
    const leftControls = titlebarSide === 'left';
    // 窗口带 mac 系统红绿灯时自绘按钮只剩遥控/全屏，锁和切歌按钮跟着靠过去；靠左时整组让开红绿灯。
    const nativeTrafficLights = useNativeTrafficLights();
    // 红绿灯是原生的，不跟界面缩放走，给它让的位置要按缩放换回 CSS 像素。
    const uiZoom = useDesktopSettingsStore(state => resolveUiZoomFactor(state.uiZoomEnabled, state.uiZoomStep));
    const windowControlsExtent = resolveWindowControlsExtent({
        hasFullscreenButton: hasFullscreenTitlebarButton,
        nativeTrafficLights,
        side: titlebarSide,
        zoom: uiZoom,
    });
    const titlebarEdge = leftControls ? 'left' : 'right';
    const clickThroughLockOffset = windowControlsExtent + CLICK_THROUGH_UNLOCK_BUTTON_GAP;
    // 置顶键紧挨着锁的左边；原生 Wayland 下置顶无效，不画它，切歌按钮顶上来。
    const showsClickThroughPin = useDesktopSettingsStore(state => state.windowAlwaysOnTopSupported)
        && hasElectronMethod('setMainWindowAlwaysOnTop');
    const isDarwin = getElectronBridge()?.platform === 'darwin';
    const clickThroughPinOffset = clickThroughLockOffset + CLICK_THROUGH_UNLOCK_BUTTON_WIDTH + CLICK_THROUGH_MEDIA_CONTROLS_GAP;
    const clickThroughMediaOffset = showsClickThroughPin
        ? clickThroughPinOffset + CLICK_THROUGH_PIN_BUTTON_WIDTH + CLICK_THROUGH_MEDIA_CONTROLS_GAP
        : clickThroughPinOffset;
    const windowControlsOffset = nativeTrafficLights && leftControls ? nativeTrafficLightsReservedWidth(uiZoom) : 0;

    const areTitlebarControlsVisible = isTitlebarRevealed || alwaysShowMainWindowTitlebar;
    // 播放页顶栏模糊背景：浅色主题压在深色画面上时，标题栏按钮看不清，开了就给播放页也垫上主页那层磨砂底。
    // 跟着按钮一起出现（悬停顶部或「始终显示标题栏控制按钮」），点击穿透时按钮都藏了，底也不画。
    const showsPlayerHeaderBlur = isPlayerView && playerHeaderBlur && !isMainWindowClickThroughEnabled;
    const shouldRenderTitlebarBackdrop = !isPlayerView || showsPlayerHeaderBlur || (useCustomWindowRadius && !isMainWindowClickThroughEnabled);
    const isTitlebarBackdropVisible = isTitlebarRevealed || (showsPlayerHeaderBlur && alwaysShowMainWindowTitlebar);
    // 开了顶栏模糊时用更实的一层：0.18 的白在深色画面上只会混成深灰，浅色主题的深色按钮照样看不清，
    // 得把底色抬到接近浅色主题的底；深色主题同理压暗。透明窗口原有的 0.18 样式不变。
    const titlebarBackdropClassName = showsPlayerHeaderBlur
        ? `absolute inset-0 backdrop-blur-md border-b ${
            isDaylight
                ? 'bg-white/65 border-black/5 shadow-[0_8px_28px_rgba(0,0,0,0.06)]'
                : 'bg-black/40 border-white/10 shadow-[0_8px_28px_rgba(0,0,0,0.20)]'
        }`
        : `absolute inset-0 backdrop-blur-sm ${
            isDaylight
                ? isPlayerView
                    ? 'bg-white/[0.18] border-b border-white/25 shadow-[0_8px_28px_rgba(0,0,0,0.06)]'
                    : 'bg-white/[0.12] border-b border-white/15'
                : isPlayerView
                    ? 'bg-black/[0.18] border-b border-white/10 shadow-[0_8px_28px_rgba(0,0,0,0.20)]'
                    : ''
        }`;

    useEffect(() => {
        onNativeTrafficLightsChange(nativeTrafficLights);
    }, [nativeTrafficLights, onNativeTrafficLightsChange]);

    // mac 系统红绿灯跟标题栏按钮同节奏：平时和点击穿透时藏掉，悬停顶部或常驻设置时放出。
    // 全屏由系统自动隐藏/唤出，这里照常联动不会打架。不画自绘标题栏时（壁纸模式）一律藏着。
    useEffect(() => {
        if (!nativeTrafficLights) return;
        void getElectronMethod('setTrafficLightsVisible')?.(usesCustomWindowChrome && areTitlebarControlsVisible && !isMainWindowClickThroughEnabled);
    }, [nativeTrafficLights, usesCustomWindowChrome, areTitlebarControlsVisible, isMainWindowClickThroughEnabled]);

    if (!usesCustomWindowChrome) {
        return null;
    }

    return (
        <div className="absolute top-0 left-0 right-0 z-[9999] h-8 pointer-events-none">
            {shouldRenderTitlebarBackdrop && (
                <motion.div
                    initial={false}
                    animate={{
                        opacity: isTitlebarBackdropVisible ? 1 : 0,
                    }}
                    transition={{ duration: 0.18, ease: 'easeOut' }}
                    className={titlebarBackdropClassName}
                />
            )}
            <div className="relative h-full">
                <TitlebarDragZone active={usesCustomWindowChrome} />
                <div
                    className={`pointer-events-auto absolute ${isDarwin ? 'top-1' : 'top-0'} z-20 h-full flex items-center`}
                    style={{ WebkitAppRegion: 'no-drag', [titlebarEdge]: clickThroughLockOffset } as React.CSSProperties}
                >
                    <button
                        type="button"
                        aria-label={isMainWindowClickThroughEnabled ? 'Disable click-through' : 'Enable click-through'}
                        title={isMainWindowClickThroughEnabled ? t('remote.disableClickThrough') : t('remote.enableClickThrough')}
                        onClick={onToggleMainWindowClickThrough}
                        className={`flex h-7 w-7 items-center justify-center rounded-full border shadow-[0_8px_24px_rgba(0,0,0,0.28)] backdrop-blur-md transition-all duration-200 ${
                            showMainWindowClickThroughToggle
                                ? 'click-through-interactive pointer-events-auto opacity-100 translate-y-0'
                                : 'pointer-events-none opacity-0 -translate-y-1'
                        } ${
                            isMainWindowClickThroughEnabled
                                ? isDaylight
                                    ? 'border-amber-500/30 bg-amber-50/80 text-amber-700 hover:bg-amber-100/90'
                                    : 'border-amber-300/35 bg-black/55 text-amber-100 hover:bg-black/70'
                                : isDaylight
                                    ? 'border-black/[0.06] bg-white/40 text-zinc-700 hover:bg-white/80 hover:text-zinc-900 shadow-[0_4px_12px_rgba(0,0,0,0.04)]'
                                    : 'border-white/15 bg-transparent text-white/75 hover:bg-black/20 hover:text-white'
                        }`}
                    >
                        {isMainWindowClickThroughEnabled ? <Lock size={14} /> : <LockOpen size={14} />}
                    </button>
                </div>
                {/* 点击穿透时窗口置顶键跟锁一起出现，在锁和切歌按钮之间；平时置顶走托盘和命令面板。 */}
                {showsClickThroughPin && (
                    <div
                        className={`pointer-events-none absolute ${isDarwin ? 'top-1' : 'top-0'} z-20 h-full flex items-center`}
                        style={{
                            [titlebarEdge]: clickThroughPinOffset,
                            ...(isMainWindowClickThroughEnabled ? { WebkitAppRegion: 'no-drag' } : null),
                        } as React.CSSProperties}
                    >
                        <ClickThroughPinButton
                            visible={isMainWindowClickThroughEnabled && showMainWindowClickThroughToggle}
                            isDaylight={isDaylight}
                        />
                    </div>
                )}
                {/* 点击穿透时窗口按钮都藏了，切歌按钮放在锁的左边，跟锁一起出现（#471）。
                    右缘离置顶键 6px：锁离右边 180px/224px、宽 28px，置顶键同宽，这组宽 86px（位置由 resolveWindowControlsExtent 算）。
                    不放锁右边：那样热区要伸到离右边 84px，压住下面窗口的最小化/最大化按钮。 */}
                <div
                    className={`pointer-events-none absolute ${isDarwin ? 'top-1' : 'top-0'} z-20 h-full flex items-center`}
                    // 只在点击穿透时扣出不可拖的区域：平时这组按钮不出现，标题栏这一段照常能拖窗口。
                    style={{
                        [titlebarEdge]: clickThroughMediaOffset,
                        ...(isMainWindowClickThroughEnabled ? { WebkitAppRegion: 'no-drag' } : null),
                    } as React.CSSProperties}
                >
                    <ClickThroughMediaControls
                        visible={isMainWindowClickThroughEnabled && showMainWindowClickThroughToggle}
                        isDaylight={isDaylight}
                        onAction={onClickThroughTransportAction}
                    />
                </div>
                <div className="pointer-events-auto absolute top-0 z-10 h-full" style={{ [titlebarEdge]: windowControlsOffset }}>
                    <WindowControls
                        side={titlebarSide}
                        revealed={areTitlebarControlsVisible}
                        isDaylight={isDaylight}
                        isMainWindowClickThroughEnabled={isMainWindowClickThroughEnabled}
                        hideFullscreenButton={hideFullscreenButton}
                    />
                </div>
            </div>
        </div>
    );
};

export default DesktopTitlebarShell;
