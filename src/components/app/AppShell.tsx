import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { Theme } from '../../types';
import { SettingsKitThemeContext } from '../modal/settings/kit/kitTheme';
import { SheetLayerContext } from '../shared/Sheet';
import { SkipLink } from '../shared/SkipLink';
import type { TransportButtonAction } from './playback/bridges/useTransportCommandRefs';
import { usePlayerOverlayRoot, usePlayerOverlayReservation } from '../../hooks/usePlayerOverlayLayout';
import { usePlayerChromeSettingsStore } from '../../stores/usePlayerChromeSettingsStore';
import { getElectronBridge, getElectronBridgeWithMethods, getElectronMethod } from '../../platform/runtime';
import type { FoliumLayoutRect } from '../../mods/folium/contract';

const DesktopTitlebarShell = lazy(() => import('./desktop/DesktopTitlebarShell'));

// Shared shell for the app container, Electron titlebar, and mounted audio node.
type AppShellProps = {
    appStyle: React.CSSProperties;
    isElectronWindow: boolean;
    hideFullscreenButton: boolean;
    usesCustomWindowChrome: boolean;
    useCustomWindowRadius: boolean;
    showTransparentWindowBorder: boolean;
    isPlayerView: boolean;
    isTitlebarRevealed: boolean;
    alwaysShowMainWindowTitlebar: boolean;
    isMainWindowClickThroughEnabled: boolean;
    showMainWindowClickThroughToggle: boolean;
    onToggleMainWindowClickThrough: () => void;
    onClickThroughTransportAction: (action: TransportButtonAction) => void;
    isDaylight: boolean;
    theme: Theme;
    audioElement: React.ReactNode;
    children: React.ReactNode;
};

const TITLEBAR_REVEAL_HEIGHT = 56;
const titlebarRevealArea = (bounds: FoliumLayoutRect): FoliumLayoutRect => ({
    left: bounds.left, top: bounds.top, width: bounds.width, height: TITLEBAR_REVEAL_HEIGHT,
});

// 透明播放窗口的圆角应该跟宿主系统的窗口圆角一致。Windows 11 原生窗口圆角是 8px，
// 之前写死的 18px 让 Folia 窗口和桌面其他窗口看着不像同一套；其余平台沿用原来的半径。
export const resolveWindowCornerRadius = (platform: string): string => (
    platform === 'win32' ? '8px' : '18px'
);

const AppShell: React.FC<AppShellProps> = ({
    appStyle,
    isElectronWindow,
    hideFullscreenButton,
    usesCustomWindowChrome,
    useCustomWindowRadius,
    showTransparentWindowBorder,
    isPlayerView,
    isTitlebarRevealed,
    alwaysShowMainWindowTitlebar,
    isMainWindowClickThroughEnabled,
    showMainWindowClickThroughToggle,
    onToggleMainWindowClickThrough,
    onClickThroughTransportAction,
    isDaylight,
    theme,
    audioElement,
    children,
}) => {
    const layoutRootRef = useRef<HTMLDivElement>(null);
    usePlayerOverlayRoot(layoutRootRef, isPlayerView, { top: usesCustomWindowChrome ? TITLEBAR_REVEAL_HEIGHT : 0, right: 0, bottom: 0, left: 0 });
    usePlayerOverlayReservation('window-titlebar-reveal', 'window', titlebarRevealArea, usesCustomWindowChrome);
    // Light or dark and the theme, for the shared parts that colour themselves wherever they open (a dialog's sheet).
    const kitTheme = useMemo(() => ({ isDaylight, theme }), [isDaylight, theme]);
    const [sheetLayer, setSheetLayer] = useState<HTMLDivElement | null>(null);
    const [isWindowMaximized, setIsWindowMaximized] = useState(false);
    const [isWindowFullscreen, setIsWindowFullscreen] = useState(false);
    const [nativeTrafficLights, setNativeTrafficLights] = useState(false);
    const titlebarSide = usePlayerChromeSettingsStore(state => state.titlebarSide);
    const leftControls = titlebarSide === 'left';

    useEffect(() => {
        const isWindowMaximizedMethod = useCustomWindowRadius ? getElectronMethod('isWindowMaximized') : null;
        if (!isWindowMaximizedMethod) {
            setIsWindowMaximized(false);
            return;
        }

        let isCancelled = false;

        const syncMaximizedState = async () => {
            try {
                const nextValue = await isWindowMaximizedMethod();
                if (!isCancelled) {
                    setIsWindowMaximized(nextValue);
                }
            } catch {
                if (!isCancelled) {
                    setIsWindowMaximized(false);
                }
            }
        };

        const handleResize = () => {
            void syncMaximizedState();
        };

        void syncMaximizedState();
        window.addEventListener('resize', handleResize);

        return () => {
            isCancelled = true;
            window.removeEventListener('resize', handleResize);
        };
    }, [useCustomWindowRadius]);

    // 全屏不等于「最大化」，不排除它，透明播放窗口在全屏下仍会保留圆角、露出背后的桌面。
    // 与 WindowControls 一样，先读一次再订阅 enter/leave-full-screen 事件，覆盖菜单和快捷键触发的全屏。
    useEffect(() => {
        const electron = useCustomWindowRadius
            ? getElectronBridgeWithMethods('isWindowFullscreen', 'onWindowFullscreenChanged')
            : null;
        if (!electron) {
            setIsWindowFullscreen(false);
            return;
        }

        let isCancelled = false;
        let fullscreenEventReceived = false;

        const unsubscribe = electron.onWindowFullscreenChanged(fullscreen => {
            fullscreenEventReceived = true;
            if (!isCancelled) {
                setIsWindowFullscreen(fullscreen);
            }
        });

        const syncFullscreenState = async () => {
            try {
                const nextValue = await electron.isWindowFullscreen();
                if (!isCancelled && !fullscreenEventReceived) {
                    setIsWindowFullscreen(nextValue);
                }
            } catch {
                if (!isCancelled && !fullscreenEventReceived) {
                    setIsWindowFullscreen(false);
                }
            }
        };

        void syncFullscreenState();

        return () => {
            isCancelled = true;
            unsubscribe();
        };
    }, [useCustomWindowRadius]);

    const shouldApplyWindowRadius = useCustomWindowRadius && !isWindowMaximized && !isWindowFullscreen;

    return (
        <div
            ref={layoutRootRef}
            className="fixed inset-0 w-full h-full flex flex-col overflow-hidden font-sans transition-colors duration-500"
            style={{
                ...appStyle,
                // 左上角有窗口按钮时（自绘的靠左，或带系统红绿灯），墙面左上角那一排（返回、刷新、分区）下移 28px 让开，见 WallBackButton.css。
                ...(usesCustomWindowChrome && (leftControls || nativeTrafficLights) ? { '--window-buttons-drop': '28px' } : null),
                borderRadius: shouldApplyWindowRadius ? resolveWindowCornerRadius(getElectronBridge()?.platform ?? '') : undefined,
                boxShadow: showTransparentWindowBorder ? 'inset 0 0 0 1px rgba(255,255,255,0.24)' : undefined,
            }}
        >
            <SkipLink targetId="main-content" />
            {isElectronWindow && (
                <Suspense fallback={null}>
                    <DesktopTitlebarShell
                        hideFullscreenButton={hideFullscreenButton}
                        usesCustomWindowChrome={usesCustomWindowChrome}
                        useCustomWindowRadius={useCustomWindowRadius}
                        isPlayerView={isPlayerView}
                        isTitlebarRevealed={isTitlebarRevealed}
                        alwaysShowMainWindowTitlebar={alwaysShowMainWindowTitlebar}
                        isMainWindowClickThroughEnabled={isMainWindowClickThroughEnabled}
                        showMainWindowClickThroughToggle={showMainWindowClickThroughToggle}
                        onToggleMainWindowClickThrough={onToggleMainWindowClickThrough}
                        onClickThroughTransportAction={onClickThroughTransportAction}
                        isDaylight={isDaylight}
                        onNativeTrafficLightsChange={setNativeTrafficLights}
                    />
                </Suspense>
            )}

            {audioElement}
            <SettingsKitThemeContext.Provider value={kitTheme}>
                <SheetLayerContext.Provider value={sheetLayer}>
                    {children}
                </SheetLayerContext.Provider>
            </SettingsKitThemeContext.Provider>
            {/* Dialogs are drawn here: after every page and window of the app, inside its colour variables. */}
            <div ref={setSheetLayer} />
        </div>
    );
};

export default AppShell;
