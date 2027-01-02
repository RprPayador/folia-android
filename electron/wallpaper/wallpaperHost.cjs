'use strict';

// electron/wallpaper/wallpaperHost.cjs
// Cross-platform desktop wallpaper host extracted from electron/main.cjs: orchestrates Wayland
// layer-shell wrapping & watchdog, X11 desktop window bounds, Windows WorkerW helper + mouse
// injection + target display resolution, multi-display selection & tray submenu, and macOS
// in-place desktop-level sinking + deferred fullscreen exit + hit panels + click guard.

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const WALLPAPER_MODE_SETTING_KEY = 'wallpaper_mode';
// Renderer-recorded: the one-time "entering wallpaper mode" warning has been accepted. The tray
// reads it to skip asking the renderer for a confirmation dialog that would not be shown anyway.
const WALLPAPER_ENTRY_CONFIRMED_SETTING_KEY = 'wallpaper_entry_confirmed';
// Windows-only helper switches; both default to on (missing = enabled).
const WALLPAPER_FORWARD_MOUSE_SETTING_KEY = 'wallpaper_forward_mouse';
const WALLPAPER_ZGUARD_SETTING_KEY = 'wallpaper_zguard';
// macOS-only: auto-hide the Dock while a wallpaper session is active. Hiding only ever applies to a
// bottom-edge Dock (side Docks stay untouched); the on/off switch is the override — turning it off
// disables even a bottom Dock. Exiting wallpaper mode or quitting restores the user's original Dock
// state either way.
const WALLPAPER_MAC_AUTOHIDE_DOCK_SETTING_KEY = 'wallpaper_mac_autohide_dock';
// Set once Folia has asked macOS for the Accessibility grant (issue #698), so a user who declined
// is not asked again on every launch.
const WALLPAPER_MAC_ACCESSIBILITY_ASKED_KEY = 'wallpaper_mac_accessibility_asked';
const WALLPAPER_WINDOWS_ATTACH_MODE_KEY = 'wallpaper_windows_attach_mode';

const MAC_WALLPAPER_STAGE_MANAGER_POLL_MS = 3000;
const MAC_WALLPAPER_TAP_RETRY_DELAY_MS = 2000;
const MAC_WALLPAPER_TAP_FAILURE_THRESHOLD = 3;
const MAC_WALLPAPER_DRAG_FLUSH_MS = 16;
const MAC_WALLPAPER_FULLSCREEN_EXIT_POLL_MS = 250;
const MAC_WALLPAPER_FULLSCREEN_EXIT_MAX_WAIT_MS = 6000;
const MAC_WALLPAPER_FRAME_SETTLE_DELAY_MS = 1000;
const MAC_WALLPAPER_FRAME_SETTLE_MAX_ATTEMPTS = 4;

/**
 * @typedef {{ x: number, y: number, width: number, height: number }} BoundsRect
 * @typedef {{ id: number, bounds: BoundsRect, label?: string, scaleFactor?: number }} ElectronDisplayLike
 * @typedef {{
 *   getAllDisplays: () => ElectronDisplayLike[],
 *   getPrimaryDisplay: () => ElectronDisplayLike,
 *   screenToDipPoint: (point: { x: number, y: number }) => { x: number, y: number },
 * }} ElectronScreenLike
 * @typedef {{
 *   isDestroyed: () => boolean,
 *   isMinimized: () => boolean,
 *   isMaximized: () => boolean,
 *   isVisible: () => boolean,
 *   isFullScreen: () => boolean,
 *   isSimpleFullScreen?: () => boolean,
 *   isResizable: () => boolean,
 *   isMovable: () => boolean,
 *   isMaximizable: () => boolean,
 *   restore: () => void,
 *   unmaximize: () => void,
 *   show: () => void,
 *   showInactive: () => void,
 *   focus: () => void,
 *   getBounds: () => BoundsRect,
 *   setBounds: (bounds: BoundsRect, animate?: boolean) => void,
 *   setResizable: (resizable: boolean) => void,
 *   setMovable: (movable: boolean) => void,
 *   setMaximizable: (maximizable: boolean) => void,
 *   setFullScreen: (flag: boolean) => void,
 *   setSimpleFullScreen: (flag: boolean) => void,
 *   setVisibleOnAllWorkspaces: (visible: boolean, options?: { visibleOnFullScreen?: boolean }) => void,
 *   setIgnoreMouseEvents: (ignore: boolean, options?: { forward?: boolean }) => void,
 *   setVibrancy: (type: string | null) => void,
 *   getNativeWindowHandle: () => Buffer,
 *   once: (event: string, listener: () => void) => void,
 *   webContents: {
 *     send: (channel: string, payload: unknown) => void,
 *     getZoomFactor: () => number,
 *     sendInputEvent: (event: Record<string, unknown>) => void,
 *   },
 *   __wallpaperWindowTransparent?: boolean,
 *   __wallpaperGeometry?: boolean,
 *   __nativeTrafficLights?: boolean,
 *   __macAlwaysOnTopElectronTouched?: boolean,
 * }} WallpaperBrowserWindowLike
 * @typedef {{
 *   get: (key: string) => unknown,
 *   set: (key: string, value: unknown) => void,
 * }} WallpaperStoreLike
 * @typedef {{
 *   isWallpaperModeEnabled: (store: WallpaperStoreLike) => boolean,
 *   isX11WallpaperMode: (opts: { platform: string, env: Record<string, string | undefined>, store: WallpaperStoreLike }) => boolean,
 *   isWallpaperWrapped: (env: Record<string, string | undefined>) => boolean,
 *   createWallpaperWatchdog: (opts: Record<string, unknown>) => {
 *     recordWrappedLaunch: () => void,
 *     startParentLivenessProbe: (opts: { parentPid: number }) => void,
 *     resetWrappedCrashCount: () => void,
 *     shouldDisableWallpaperMode: () => boolean,
 *     handleWindowBuildFailure: () => void,
 *     handleRendererGone: (details: unknown) => void,
 *     relaunchSelfNormal: () => void,
 *   },
 * }} WallpaperWatchdogModule
 * @typedef {{
 *   createWindowsWallpaperController: (opts: Record<string, unknown>) => {
 *     attach: () => string,
 *     detach: (opts?: { onDetached?: () => void }) => boolean,
 *     killHelper: () => void,
 *     isAttached: () => boolean,
 *   },
 * }} WindowsWallpaperControllerModule
 * @typedef {{
 *   createWindowsWallpaperTargetResolver: (opts: Record<string, unknown>) => {
 *     resolve: () => ElectronDisplayLike | null,
 *     peek: () => ElectronDisplayLike | null,
 *     current: () => ElectronDisplayLike | null,
 *     rememberFromWindow: (win: WallpaperBrowserWindowLike | null) => void,
 *     clear: () => void,
 *   },
 * }} WindowsWallpaperTargetModule
 * @typedef {{
 *   createWindowsWallpaperMouseInjector: (opts: Record<string, unknown>) => {
 *     forward: (event: unknown) => void,
 *   },
 * }} WindowsWallpaperMouseModule
 * @typedef {{
 *   MAX_HIT_PANELS: number,
 *   coversWholeWallpaper: (stage: { enabled: boolean, hidesDesktopItems: boolean }) => boolean,
 *   createMacWallpaperHitPanels: (opts: { level: number, primaryHeight: () => number }) => {
 *     apply: (rects: readonly BoundsRect[]) => void,
 *     clear: () => void,
 *     destroy: () => void,
 *   },
 *   readStageManagerDesktop: () => { enabled?: boolean, hidesDesktopItems?: boolean } | null,
 *   toScreenHitRects: (rects: readonly unknown[], bounds: BoundsRect, zoomFactor: number) => BoundsRect[],
 * }} MacWallpaperHitPanelsModule
 * @typedef {{
 *   createMacDesktopClickGuard: (opts: { libraryPath: () => string }) => {
 *     start: (frame: BoundsRect) => boolean,
 *     stop: () => void,
 *     lastFailure: () => string | null,
 *     requestAccess: () => void,
 *   },
 *   isAccessibilityTrusted: () => boolean,
 * }} MacDesktopClickGuardModule
 * @typedef {{
 *   shouldRebuildBeforeMacWallpaper: (opts: {
 *     nativeTrafficLights: boolean,
 *     canEnterWallpaper: boolean,
 *     fullscreen: boolean,
 *   }) => boolean,
 *   shouldRebuildAfterMacWallpaper: (opts: {
 *     settingEnabled: boolean,
 *     nativeTrafficLights: boolean,
 *   }) => boolean,
 * }} NativeTrafficLightsModule
 * @typedef {{
 *   trayWallpaperDisplay: string,
 *   trayWallpaperDisplayAuto: string,
 *   trayWallpaperDisplayPrimary: string,
 * }} WallpaperTrayLocaleLike
 * @typedef {{
 *   app: { exit: (code: number) => void, getPath: (name: string) => string },
 *   screen: ElectronScreenLike,
 *   store: WallpaperStoreLike,
 *   getMainWindow: () => WallpaperBrowserWindowLike | null,
 *   setMainWindow: (win: WallpaperBrowserWindowLike | null) => void,
 *   createWindow: () => unknown,
 *   flushPageStorage: () => void,
 *   killHifiSessionSync: () => void,
 *   getModSystem: () => { noteNormalQuit?: () => void } | null,
 *   getStoredWindowState: () => { bounds?: BoundsRect | null, isMaximized?: boolean },
 *   getPublicSettings: () => Record<string, unknown>,
 *   isTransparentPlayerBackgroundEnabled: () => boolean,
 *   reconcileWindowsWallpaperWindowTransparency: () => void,
 *   onDegrade: () => void,
 *   setMainWindowClickThroughEnabled: (enabled: boolean) => void,
 *   requestWindowPlaybackHandoff: () => Promise<unknown>,
 *   recreateMainWindowWithTransparencyMode: (transparent: boolean, handoff: unknown) => unknown,
 *   refreshTrayMenu: () => void,
 *   refreshBackgroundThrottling: () => void,
 *   readStoredBoolean: (key: string, fallback: boolean) => boolean,
 *   getMainWindowAlwaysOnTop: () => boolean,
 *   setMainWindowAlwaysOnTopFlag: (value: boolean) => void,
 *   onMacWallpaperActiveChanged?: (active: boolean) => void,
 *   settingKeys: {
 *     MAIN_WINDOW_ALWAYS_ON_TOP_SETTING_KEY: string,
 *     USE_NATIVE_MAC_TRAFFIC_LIGHTS_SETTING_KEY: string,
 *   },
 *   wallpaperWatchdogModule: WallpaperWatchdogModule,
 *   windowsWallpaperModule: WindowsWallpaperControllerModule,
 *   windowsWallpaperTargetModule: WindowsWallpaperTargetModule,
 *   windowsWallpaperMouseModule: WindowsWallpaperMouseModule,
 *   macWallpaperHitPanelsModule: MacWallpaperHitPanelsModule,
 *   macDesktopClickGuardModule: MacDesktopClickGuardModule,
 *   nativeTrafficLightsModule: NativeTrafficLightsModule,
 * }} WallpaperHostOptions
 */

const macWallpaperModule = require('./macWallpaperController.cjs');
const {
    WALLPAPER_DISPLAY_SETTING_KEY,
    normalizeWallpaperDisplayChoice,
    resolveWallpaperDisplay,
    isSameDisplay,
    shouldMoveWallpaper,
    describeWallpaperDisplays,
} = require('./wallpaperDisplay.cjs');

/**
 * Creates the cross-platform desktop wallpaper host with explicit dependency injection.
 * @param {WallpaperHostOptions} options
 */
function createWallpaperHost(options) {
    const {
        app,
        screen,
        store,
        getMainWindow,
        setMainWindow,
        createWindow,
        flushPageStorage,
        killHifiSessionSync,
        getModSystem,
        getStoredWindowState,
        getPublicSettings,
        isTransparentPlayerBackgroundEnabled,
        reconcileWindowsWallpaperWindowTransparency,
        onDegrade,
        setMainWindowClickThroughEnabled,
        requestWindowPlaybackHandoff,
        recreateMainWindowWithTransparencyMode,
        refreshTrayMenu,
        refreshBackgroundThrottling,
        readStoredBoolean,
        getMainWindowAlwaysOnTop,
        setMainWindowAlwaysOnTopFlag,
        onMacWallpaperActiveChanged,
        settingKeys,
        wallpaperWatchdogModule,
        windowsWallpaperModule,
        windowsWallpaperTargetModule,
        windowsWallpaperMouseModule,
        macWallpaperHitPanelsModule,
        macDesktopClickGuardModule,
        nativeTrafficLightsModule,
    } = options;

    const { createWindowsWallpaperTargetResolver } = windowsWallpaperTargetModule;
    const { createWindowsWallpaperMouseInjector } = windowsWallpaperMouseModule;
    const {
        MAX_HIT_PANELS,
        coversWholeWallpaper,
        createMacWallpaperHitPanels,
        readStageManagerDesktop,
        toScreenHitRects,
    } = macWallpaperHitPanelsModule;
    const { createMacDesktopClickGuard, isAccessibilityTrusted } = macDesktopClickGuardModule;
    const {
        shouldRebuildBeforeMacWallpaper,
        shouldRebuildAfterMacWallpaper,
    } = nativeTrafficLightsModule;

    /** @type {ReturnType<typeof setTimeout> | null} */
    let wallpaperModeRelaunchTimer = null;
    let wallpaperModeRelaunchGeneration = 0;

    // Thin wrappers over electron/wallpaper/wallpaperWatchdog.cjs so the call sites keep their
    // existing signatures while the predicates stay a single source of truth in the module.
    function isWallpaperModeEnabled() {
        return wallpaperWatchdogModule.isWallpaperModeEnabled(store);
    }

    // Wallpaper mode ships only where the window can be sunk into a desktop layer
    // (X11/Wayland/Windows/macOS desktop-level sink); tray/settings surfaces gate on this.
    function isWallpaperModeSupportedPlatform() {
        return process.platform === 'linux' || process.platform === 'win32' || process.platform === 'darwin';
    }

    // X11 wallpaper mode: the main window is a _NET_WM_WINDOW_TYPE_DESKTOP window. It shares the
    // desktop layer with the KDE desktop window, and because desktop windows are rendered unredirected
    // there is no composited backdrop behind them. Click-through is therefore unavailable there: it
    // would let clicks reach the KDE desktop window, which KWin then raises above Folia (both are
    // desktop-type, the topmost wins), covering the wallpaper.
    function isX11WallpaperMode() {
        return wallpaperWatchdogModule.isX11WallpaperMode({
            platform: process.platform,
            env: process.env,
            store,
        });
    }

    // The wrapped child keeps FOLIA_WRAPPED_BY_WINDOWTOLAYER=1; it must never wrap itself again.
    function isWallpaperWrapped() {
        return wallpaperWatchdogModule.isWallpaperWrapped(process.env);
    }

    // The binary ships as resources/windowtolayer (built by packaging/linux/build-windowtolayer.mjs).
    // FOLIA_WINDOWTOLAYER_PATH overrides it for non-packaged (dev) runs; the dev:electron* scripts
    // inject `build/windowtolayer` (produced by `npm run build:windowtolayer`) so wallpaper mode also
    // works outside an electron-builder package. A missing binary just disables wallpaper mode.
    function resolveWindowToLayerPath() {
        const override = process.env.FOLIA_WINDOWTOLAYER_PATH;
        if (override) {
            return fs.existsSync(override) ? override : null;
        }
        const candidate = path.join(process.resourcesPath, 'windowtolayer');
        return fs.existsSync(candidate) ? candidate : null;
    }

    // app.exit() does not wait for the pages' storage (localStorage, a sign-in among it) to reach the
    // disk: it is asked to be written first (crashLog.cjs `flushPageStorage`). That only asks, so the
    // exit is not held. `what` names the exit in the line that says the asking failed.
    /**
     * @param {number} code
     * @param {string} what
     */
    const exitAfterAskingStorageWritten = (code, what) => {
        try {
            flushPageStorage();
        } catch (error) {
            console.error(`[Wallpaper] Failed to ask for the pages' storage to be written before the ${what}`, error);
        }
        killHifiSessionSync();
        app.exit(code);
    };

    // Enables wallpaper mode on Wayland: spawn windowtolayer wrapping a fresh Folia child, then the
    // old process exits once the wrapper has spawned. Spawn failure (ENOENT/EACCES) arrives on the
    // async 'error' event, never as a synchronous throw, so we revert the setting instead of crashing.
    /**
     * @param {{ onError?: (err: Error) => void }} [params]
     * @returns {Promise<'missing' | 'error' | 'spawned'>}
     */
    function launchWrappedSelf({ onError } = {}) {
        const wtl = resolveWindowToLayerPath();
        if (!wtl) {
            console.warn('[Wallpaper] windowtolayer missing, cannot enable wallpaper mode');
            store.set(WALLPAPER_MODE_SETTING_KEY, false);
            onError?.(new Error('windowtolayer binary is missing'));
            return Promise.resolve('missing');
        }

        return new Promise((resolve) => {
            const child = spawn(
                wtl,
                ['--layer=bottom', '--interactivity=all', process.execPath, ...process.argv.slice(1)],
                {
                    env: { ...process.env, FOLIA_WRAPPED_BY_WINDOWTOLAYER: '1', FOLIA_RELAUNCH: '1' },
                    stdio: 'inherit',
                },
            );
            child.once('error', (err) => {
                console.error('[Wallpaper] windowtolayer spawn failed, reverting wallpaper mode', err);
                store.set(WALLPAPER_MODE_SETTING_KEY, false);
                onError?.(err);
                resolve('error');
            });
            child.once('spawn', () => {
                resolve('spawned');
                // app.exit() skips `before-quit`. For the mods' start note this restart is a normal way
                // out: taken up here, or the wrapped copy would find it and ask about a start that failed.
                try {
                    getModSystem()?.noteNormalQuit?.();
                } catch (error) {
                    console.error('[Mods] Failed to take up the start note', error);
                }
                exitAfterAskingStorageWritten(0, 'restart');
            });
        });
    }

    // Watchdog: liveness probe + recovery-to-normal-window live in electron/wallpaper/wallpaperWatchdog.cjs
    // (dependency-injected here so the same logic is unit-testable and simulatable headless).
    const wallpaperWatchdog = wallpaperWatchdogModule.createWallpaperWatchdog({
        store,
        env: process.env,
        spawnFn: spawn,
        execPath: () => process.execPath,
        argv: () => process.argv.slice(1),
        getPpid: () => process.ppid,
        // As at the restart above: the pages' storage is asked to be written before app.exit().
        exit: (/** @type {number} */ code) => exitAfterAskingStorageWritten(code, 'relaunch'),
        killFn: process.kill.bind(process),
        probeIntervalMs: 2000,
    });

    // --- Windows wallpaper mode (WorkerW parenting via folia-wallpaper-helper.exe) ---
    // Unlike the Linux paths there is no relaunch: the helper parents the existing window into the
    // WorkerW layer at runtime. Mode toggles recreate the window in place with a playback handoff.

    // Windows wallpaper mode: the main window is parented below the desktop icons. Click-through
    // is refused here as well — after SetParent the clicks never reach the window anyway, so an
    // ignore-mouse state would only leave the UI answering clicks that cannot happen.
    function isWindowsWallpaperMode() {
        return process.platform === 'win32' && wallpaperWatchdogModule.isWallpaperModeEnabled(store);
    }

    // Desktop architecture the wallpaper helper last attached to, as reported by its `attached`
    // event ('raised' = Win11 24H2+ layered shell view, 'classic' = Win10/early Win11). Persisted
    // because it is a per-machine property: the window builder needs it before the first attach.
    // A transparent Electron window only keeps presenting after SetParent on the raised desktop —
    // on classic the WS_EX_LAYERED redirection surface dies with the re-parent and the wallpaper
    // presents black (renderer keeps painting; only the window surface is lost, verified on
    // Win10 17763), so classic-mode wallpaper windows are always built opaque.
    /** @type {'raised' | 'classic'} */
    let wallpaperWindowsAttachMode = store.get(WALLPAPER_WINDOWS_ATTACH_MODE_KEY) === 'raised' ? 'raised' : 'classic';

    function getWallpaperWindowsAttachMode() {
        return wallpaperWindowsAttachMode;
    }

    function isWindowsWallpaperTransparentSupported() {
        return wallpaperWindowsAttachMode === 'raised';
    }

    function needsWindowsWallpaperTransparencyRebuild() {
        const mainWindow = getMainWindow();
        if (process.platform !== 'win32' || !isWindowsWallpaperMode() || !mainWindow || mainWindow.isDestroyed()) {
            return false;
        }
        const desiredTransparent = isTransparentPlayerBackgroundEnabled() && isWindowsWallpaperTransparentSupported();
        return mainWindow.__wallpaperWindowTransparent !== desiredTransparent;
    }

    // The helper ships as resources/folia-wallpaper-helper.exe (built by
    // packaging/windows/build-wallpaper-helper.mjs). FOLIA_WALLPAPER_HELPER_PATH overrides it for
    // non-packaged (dev) runs, mirroring FOLIA_WINDOWTOLAYER_PATH. A missing binary just disables
    // wallpaper mode (attach reports 'missing' and the renderer learns via wallpaper-mode-changed).
    function resolveWallpaperHelperPath() {
        const override = process.env.FOLIA_WALLPAPER_HELPER_PATH;
        if (override) {
            return fs.existsSync(override) ? override : null;
        }
        const candidate = path.join(process.resourcesPath, 'folia-wallpaper-helper.exe');
        return fs.existsSync(candidate) ? candidate : null;
    }

    function refreshWindowsDesktopWallpaper() {
        if (process.platform !== 'win32') {
            return;
        }
        const helperPath = resolveWallpaperHelperPath();
        if (!helperPath) {
            return;
        }
        try {
            const child = spawn(helperPath, ['refresh'], { stdio: 'ignore', detached: true });
            child.on('error', (err) => {
                console.warn('[WallpaperWin] desktop wallpaper refresh failed', err);
            });
            child.unref();
        } catch (err) {
            console.warn('[WallpaperWin] desktop wallpaper refresh could not be spawned', err);
        }
    }

    function getMainWindowNativeHwnd() {
        const mainWindow = getMainWindow();
        if (!mainWindow || mainWindow.isDestroyed()) {
            return null;
        }
        try {
            const handle = mainWindow.getNativeWindowHandle();
            return handle.length >= 8 ? Number(handle.readBigUInt64LE(0)) : handle.readUInt32LE(0);
        } catch {
            return null;
        }
    }

    // --- Wallpaper display choice (Settings → Desktop; the rules are in electron/wallpaper/wallpaperDisplay.cjs) ---

    // The display the user chose for wallpaper mode; null is the automatic rule.
    function getWallpaperDisplayChoice() {
        return normalizeWallpaperDisplayChoice(store.get(WALLPAPER_DISPLAY_SETTING_KEY));
    }

    // Target display of the wallpaper session: the monitor the wallpaper window fills. Resolution
    // order (display chosen in Settings → live ordinary window → session target → WINDOW_BOUNDS →
    // primary) lives in electron/wallpaper/windowsWallpaperTarget.cjs.
    const windowsWallpaperTarget = createWindowsWallpaperTargetResolver({
        screen,
        getStoredBounds: () => getStoredWindowState().bounds,
        getMainWindow,
        getDisplayChoice: () => getWallpaperDisplayChoice(),
    });

    // Bounds of the display the wallpaper fills. The primary display is the last resort so a window is
    // never created with an unusable geometry.
    function getWallpaperTargetBounds() {
        return (windowsWallpaperTarget.resolve() ?? screen.getPrimaryDisplay()).bounds;
    }

    // --- Windows wallpaper mode mouse injection (sendInputEvent) ---
    // The helper reports desktop mouse input (move + left button) as JSONL events in *physical* screen
    // pixels (it is per-monitor DPI aware, see the helper's main.rs); the injector converts them into
    // Chromium's DIP space with screen.screenToDipPoint, makes them window-relative and injects them at
    // the Chromium input-pipeline level. Posting WM_MOUSEMOVE/WM_LBUTTONDOWN to the window directly is
    // not an option: Chromium arms TrackMouseEvent on the first processed WM_MOUSEMOVE, but the real
    // cursor physically sits on the desktop icon layer above the wallpaper window, so the system
    // instantly answers WM_MOUSELEAVE and hover is torn down between every forwarded move (measured
    // 300–500 enter/leave pairs per second). See electron/wallpaper/windowsWallpaperMouse.cjs.
    const windowsWallpaperMouse = createWindowsWallpaperMouseInjector({
        screen,
        getMainWindow,
    });

    // Injects one helper mouse event into the main window's renderer.
    /** @param {unknown} event */
    function forwardWallpaperMouseInput(event) {
        windowsWallpaperMouse.forward(event);
    }

    // Helper process lifecycle + heartbeat watchdog + crash-loop breaker. The recovery callbacks
    // rebuild the main window when the helper cannot keep it (window destroyed with its WorkerW,
    // renderer crash, repeated failures) — degrade clears wallpaper_mode and comes back as a
    // normal window without an app relaunch.
    const windowsWallpaper = windowsWallpaperModule.createWindowsWallpaperController({
        store,
        helperPath: () => resolveWallpaperHelperPath(),
        getHwnd: getMainWindowNativeHwnd,
        onDegrade,
        onReattachNeeded: () => {
            rebuildWindowsWallpaperSession();
        },
        onAttachMode: (/** @type {unknown} */ mode) => {
            if (mode !== 'raised' && mode !== 'classic') {
                return;
            }
            if (mode === wallpaperWindowsAttachMode) {
                return;
            }
            wallpaperWindowsAttachMode = mode;
            store.set(WALLPAPER_WINDOWS_ATTACH_MODE_KEY, mode);
            const mainWindow = getMainWindow();
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('wallpaper-mode-changed', getPublicSettings());
            }
            reconcileWindowsWallpaperWindowTransparency();
        },
        onMouseInput: forwardWallpaperMouseInput,
    });

    // Renderer crash / WorkerW teardown broke the wallpaper session: attach the helper to a live
    // window, or rebuild one first when the Folia window was destroyed together with the WorkerW.
    function rebuildWindowsWallpaperSession() {
        if (process.platform !== 'win32' || !isWindowsWallpaperMode()) {
            return;
        }
        windowsWallpaper.killHelper();
        const mainWindow = getMainWindow();
        if (!mainWindow || mainWindow.isDestroyed()) {
            setMainWindow(null);
            createWindow();
        }
        windowsWallpaper.attach();
    }

    // macOS and X11: the chosen display while it is connected, else the primary display, which is
    // where the wallpaper went before there was a choice. Windows has its own order
    // (windowsWallpaperTarget.cjs).
    function getChosenOrPrimaryWallpaperDisplay() {
        const choice = getWallpaperDisplayChoice();
        if (choice) {
            try {
                const chosen = resolveWallpaperDisplay(screen.getAllDisplays(), choice);
                if (chosen) {
                    return chosen;
                }
            } catch {
                // The display list is changing; the primary display is the answer for now.
            }
        }
        return screen.getPrimaryDisplay();
    }

    // X11: { id, bounds } of the display the desktop window was built on, kept to tell later whether
    // the wallpaper has to move (applyWallpaperDisplayChoice).
    /** @type {{ id: number, bounds: BoundsRect } | null} */
    let x11WallpaperDisplay = null;

    function getX11WallpaperBounds() {
        const display = getChosenOrPrimaryWallpaperDisplay();
        x11WallpaperDisplay = { id: display.id, bounds: display.bounds };
        return display.bounds;
    }

    // What the settings page draws: the connected displays, the stored choice, and the display the
    // wallpaper is on, or would be on if it were entered now.
    function getWallpaperDisplaysState() {
        const choice = getWallpaperDisplayChoice();
        try {
            const active = process.platform === 'win32'
                ? (windowsWallpaperTarget.peek() ?? screen.getPrimaryDisplay())
                : getChosenOrPrimaryWallpaperDisplay();
            return describeWallpaperDisplays({
                displays: screen.getAllDisplays(),
                primaryId: screen.getPrimaryDisplay().id,
                choice,
                active,
            });
        } catch {
            // Screen lookups can throw while the display topology is changing; the change event that
            // follows sends the list again.
            return describeWallpaperDisplays({ displays: [], primaryId: null, choice, active: null });
        }
    }

    function notifyWallpaperDisplaysChanged() {
        const mainWindow = getMainWindow();
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('wallpaper-displays-changed', getWallpaperDisplaysState());
        }
        // The tray lists the same choice, so it follows every change the settings page is told of.
        refreshTrayMenu();
    }

    // The tray's copy of the settings row: the same choice, offered under the same rule (more than
    // one display, on Windows, macOS or Linux X11; Wayland places the layer itself), and the displays
    // named and numbered as the settings map does (left to right, then top to bottom). null when there
    // is nothing to choose.
    /**
     * @param {WallpaperTrayLocaleLike} locale
     */
    function buildWallpaperDisplayTrayItem(locale) {
        const offered = process.platform === 'win32' || process.platform === 'darwin'
            || (process.platform === 'linux' && !process.env.WAYLAND_DISPLAY);
        if (!offered) {
            return null;
        }
        const state = getWallpaperDisplaysState();
        if (state.displays.length < 2) {
            return null;
        }
        const ordered = [...state.displays].sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
        return {
            label: locale.trayWallpaperDisplay,
            submenu: [
                {
                    label: locale.trayWallpaperDisplayAuto,
                    type: 'radio',
                    checked: state.choice === null,
                    click: () => setWallpaperDisplayChoice(null),
                },
                ...ordered.map((display, index) => ({
                    label: [
                        index + 1,
                        `${Math.round(display.bounds.width * display.scaleFactor)} × ${Math.round(display.bounds.height * display.scaleFactor)}`,
                        display.primary ? locale.trayWallpaperDisplayPrimary : '',
                        display.label,
                    ].filter(Boolean).join(', '),
                    type: 'radio',
                    // A chosen display that is not connected leaves every entry unchecked, as on the settings map.
                    checked: state.choice !== null && state.chosenId === display.id,
                    click: () => setWallpaperDisplayChoice(display.id),
                })),
            ],
        };
    }

    // Moves a running wallpaper after the choice or the display list changed, each platform through
    // the path it already has for putting its wallpaper window on a display: macOS re-runs the frame
    // step; Windows rebuilds the window on the new display and re-attaches the helper (the helper
    // fills the display the window is on when it attaches, so the window has to be built there
    // first); X11 relaunches. Resolves true when it did that, false when the wallpaper is not up or
    // is where it belongs.
    //
    // Where it belongs depends on what changed. A newly chosen display (`choiceChanged`) gets the
    // wallpaper at once. Back to "automatic", macOS and X11 return to the primary display; on Windows
    // "automatic" follows the app window, so a wallpaper that is up stays where it is. A display change moves the
    // wallpaper only for a chosen display that was unplugged or came back (shouldMoveWallpaper);
    // without a choice it leaves the wallpaper where it is, as before.
    let wallpaperDisplayApplyGeneration = 0;
    /**
     * @param {{ choiceChanged?: boolean }} [params]
     * @returns {Promise<boolean>}
     */
    async function applyWallpaperDisplayChoice({ choiceChanged = false } = {}) {
        if (process.platform === 'darwin') {
            const mainWindow = getMainWindow();
            // A deferred entry owns the frame until the full-screen exit lands, and reads the choice then.
            if (!isMacWallpaperActive || macWallpaperPendingEnter || !mainWindow || mainWindow.isDestroyed()) {
                return false;
            }
            applyMacWallpaperFrame(); // no-op when the window already fills the display it belongs on
            applyMacAmbientLevel();
            return true;
        }
        const onWindows = isWindowsWallpaperMode();
        if (!onWindows && !isX11WallpaperMode()) {
            return false;
        }
        const hasToMove = () => {
            try {
                const current = onWindows ? windowsWallpaperTarget.current() : x11WallpaperDisplay;
                if (choiceChanged) {
                    // Windows, back to automatic: that rule follows the app window, and with the wallpaper up
                    // there is no app window to follow. The wallpaper stays where it is; the next entry
                    // follows the window again.
                    if (onWindows && !getWallpaperDisplayChoice()) {
                        return false;
                    }
                    const target = onWindows ? windowsWallpaperTarget.peek() : getChosenOrPrimaryWallpaperDisplay();
                    return Boolean(current && target) && !isSameDisplay(target, current);
                }
                return shouldMoveWallpaper(screen.getAllDisplays(), getWallpaperDisplayChoice(), current);
            } catch {
                return false;
            }
        };
        if (!hasToMove()) {
            return false;
        }
        wallpaperDisplayApplyGeneration += 1;
        const generation = wallpaperDisplayApplyGeneration;
        const handoff = await requestWindowPlaybackHandoff();
        // The page took a moment to answer: a newer change, a mode toggle or another rebuild may have
        // settled this one meanwhile.
        if (generation !== wallpaperDisplayApplyGeneration || !hasToMove()) {
            return false;
        }
        if (onWindows) {
            if (!isWindowsWallpaperMode()) {
                return false;
            }
            console.log('[WallpaperWin] the wallpaper belongs on another display now, rebuilding its window there');
            recreateMainWindowWithTransparencyMode(isTransparentPlayerBackgroundEnabled(), handoff);
            return true;
        }
        if (!isX11WallpaperMode()) {
            return false;
        }
        console.log('[Wallpaper] the wallpaper belongs on another display now, relaunching');
        wallpaperWatchdog.relaunchSelfNormal();
        return true;
    }

    // Stores the display the settings page picked (null: automatic) and applies it to a running
    // wallpaper. The page names the display by id only: geometry and label are taken from the
    // connected display itself, and an id that is not connected changes nothing.
    /**
     * @param {number | null} displayId
     */
    function setWallpaperDisplayChoice(displayId) {
        let nextChoice = null;
        if (displayId !== null) {
            try {
                nextChoice = normalizeWallpaperDisplayChoice(screen.getAllDisplays().find((display) => display.id === displayId));
            } catch {
                nextChoice = null;
            }
            if (!nextChoice) {
                console.warn('[Wallpaper] display choice refused: no connected display has id', displayId);
                return getWallpaperDisplaysState();
            }
        }
        store.set(WALLPAPER_DISPLAY_SETTING_KEY, nextChoice);
        console.log(
            '[Wallpaper] display choice:',
            nextChoice
                ? `display ${nextChoice.id}, ${nextChoice.bounds.width}x${nextChoice.bounds.height} at ${nextChoice.bounds.x},${nextChoice.bounds.y}`
                : 'automatic',
        );
        applyWallpaperDisplayChoice({ choiceChanged: true }).catch((/** @type {unknown} */ error) => {
            console.warn('[Wallpaper] applying the display choice failed', error);
        });
        notifyWallpaperDisplaysChanged();
        return getWallpaperDisplaysState();
    }

    // --- macOS wallpaper mode (in-place desktop-level sink; no helper / no relaunch) ---
    // Unlike Windows (helper re-parent) and Linux (windowtolayer / X11 desktop window), macOS sinks
    // the LIVE main window below the Finder icons with a koffi NSWindow setLevel: call, then uses a
    // listen-only CGEventTap to forward clicks that macOS routes to the bare desktop into the
    // renderer. All of the FFI + Dock logic lives in macWallpaperController.cjs; this module wires
    // it to the Electron window and to the same wallpaper_mode setting the other platforms use.
    /** @type {ReturnType<typeof macWallpaperModule.createMacWallpaperController> | null} */
    let macWallpaperControllerInstance = null;
    let isMacWallpaperActive = false;
    /**
     * @param {boolean} active
     */
    function setMacWallpaperActiveFlag(active) {
        isMacWallpaperActive = active;
        onMacWallpaperActiveChanged?.(active);
    }
    let isMacWallpaperInteractionEnabled = false;
    let macWallpaperTapFailures = 0;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let macWallpaperTapRetryTimer = null;
    /** @type {{ bounds: BoundsRect, resizable: boolean, movable: boolean, maximizable: boolean, nativeBlurEnabled: boolean } | null} */
    let macWallpaperSavedState = null;
    let macWallpaperMouseDownAt = { at: 0, x: 0, y: 0 };
    /** @type {import('./macWallpaperController.cjs').MacTapForwardEvent | null} */
    let macWallpaperPendingDrag = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let macWallpaperDragTimer = null;
    // Deferred-entry state: entering wallpaper mode while the window is in native (Space-based)
    // full screen must wait for the exit animation to land before sinking the window (see
    // deferMacWallpaperEnterUntilFullScreenExit). These timers/flags are single-flight and bounded
    // so they can never reschedule themselves off resize events (that looped once before).
    let macWallpaperPendingEnter = false; // posture deferred until a full-screen exit has landed
    let macWallpaperEnterPollElapsed = 0;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let macWallpaperEnterPollTimer = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let macWallpaperSettleTimer = null;
    let macWallpaperSettleAttempts = 0;
    // Click catchers over the wallpaper's controls, so a click on them never reaches Finder's desktop
    // and Stage Manager does not react to it (issue #698; macWallpaperHitPanels.cjs). The renderer
    // reports the controls' rects (viewport CSS px).
    /** @type {ReturnType<MacWallpaperHitPanelsModule['createMacWallpaperHitPanels']> | null} */
    let macWallpaperHitPanelsInstance = null;
    /** @type {unknown[]} */
    let macWallpaperHitRects = [];
    // Stage Manager (issue #698). With the desktop items hidden while it is on: one catcher over the
    // whole wallpaper (macWallpaperHitPanels.cjs), no grant needed. With the icons shown: the click
    // guard library (macDesktopClickGuard.cjs) once Folia holds the Accessibility grant, else the
    // catchers over the controls only and a one-time hint. Stage Manager's settings and the grant are
    // re-read on a slow timer while the wallpaper takes input, so changes apply without a restart.
    let macWallpaperStageState = { enabled: false, hidesDesktopItems: false, trusted: false };
    /** @type {ReturnType<typeof setInterval> | null} */
    let macWallpaperStageManagerTimer = null;
    /** @type {ReturnType<MacDesktopClickGuardModule['createMacDesktopClickGuard']> | null} */
    let macWallpaperClickGuardInstance = null;
    let macWallpaperAccessibilityHinted = false;

    function isMacWallpaperMode() {
        return process.platform === 'darwin' && isWallpaperModeEnabled();
    }

    // The controller needs app.getPath('userData') (Dock crash marker), which is only available
    // after app ready; it is created lazily on first use.
    function getMacWallpaperController() {
        if (process.platform !== 'darwin') {
            return null;
        }
        if (!macWallpaperControllerInstance) {
            try {
                macWallpaperControllerInstance = macWallpaperModule.createMacWallpaperController({
                    store,
                    userDataPath: () => app.getPath('userData'),
                });
            } catch (error) {
                console.warn('[WallpaperMac] controller init failed', error);
                macWallpaperControllerInstance = null;
            }
        }
        return macWallpaperControllerInstance;
    }

    /**
     * @param {WallpaperBrowserWindowLike | null | undefined} win
     * @returns {boolean}
     */
    function isMacSimpleFullScreen(win) {
        if (!win || win.isDestroyed() || typeof win.isSimpleFullScreen !== 'function') {
            return false;
        }
        try {
            return win.isSimpleFullScreen();
        } catch {
            return false;
        }
    }

    // Ambient wallpaper posture: present on every Space, sunk below the Finder icons, click-through.
    // The all-spaces + FullScreenAuxiliary collection bits come from Electron's own API here; a raw
    // koffi setCollectionBehavior(81) would clobber the FullScreenAuxiliary bit (controller note).
    function applyMacAmbientLevel() {
        const controller = getMacWallpaperController();
        const mainWindow = getMainWindow();
        if (!controller || !mainWindow || mainWindow.isDestroyed()) {
            return false;
        }
        try {
            mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
        } catch {
            // ignore
        }
        const desktopLevel = controller.desktopLevel();
        if (typeof desktopLevel === 'number') {
            controller.setLevel(mainWindow, desktopLevel);
        }
        try {
            mainWindow.setIgnoreMouseEvents(true, { forward: true });
        } catch {
            // ignore
        }
        return true;
    }

    // True full-bleed: a plain setBounds(display.bounds) is clamped to the workArea on macOS, so a
    // menu-bar strip and dock gap would leak the real wallpaper. Simple full screen covers the whole
    // display. The caller re-asserts the ambient level afterwards (the presentation change rewrites
    // it). NOTE: simple full screen must be entered FIRST — setBounds(display.bounds) beforehand is
    // clamped by macOS to (0, menuBarHeight, displayW, displayH) (full height, bottom off-screen),
    // and the origin-shift animation into simple full screen can leave the web-contents view offset
    // by the menu-bar height inside the window (measured: the page paints full height, the screen
    // shows an empty menu-bar strip of the desktop behind it).
    function applyMacWallpaperFrame() {
        const controller = getMacWallpaperController();
        const mainWindow = getMainWindow();
        if (!controller || !mainWindow || mainWindow.isDestroyed()) {
            return false;
        }
        try {
            // The display chosen in Settings while it is connected, else the primary display.
            const target = getChosenOrPrimaryWallpaperDisplay().bounds;
            const current = mainWindow.getBounds();
            const frameChanged = current.x !== target.x
                || current.y !== target.y
                || current.width !== target.width
                || current.height !== target.height;
            if (!isMacSimpleFullScreen(mainWindow)) {
                // Enters simple full screen in ONE animation straight from the current frame: Electron
                // frames the window to the full display itself, so no workArea-clamped intermediate
                // frame exists for the content view to get stuck on.
                mainWindow.setSimpleFullScreen(true);
            }
            if (frameChanged && isMacSimpleFullScreen(mainWindow)) {
                // The window is in simple full screen at another frame than the target display's (a
                // display chosen in Settings, or a changed display): re-framing it is safe (setBounds is
                // not blocked in simple full screen).
                mainWindow.setBounds(target, false);
            }
            return true;
        } catch (error) {
            console.warn('[WallpaperMac] apply wallpaper frame failed', error);
            return false;
        }
    }

    // Drops every deferred-entry / settle timer the entry may have left behind. Called from the
    // exit path (toggle off, rollback, window closed) so a cancelled entry can never sink the
    // window after the fact.
    function clearMacWallpaperDeferredState() {
        macWallpaperPendingEnter = false;
        macWallpaperEnterPollElapsed = 0;
        if (macWallpaperEnterPollTimer) {
            clearTimeout(macWallpaperEnterPollTimer);
            macWallpaperEnterPollTimer = null;
        }
        if (macWallpaperSettleTimer) {
            clearTimeout(macWallpaperSettleTimer);
            macWallpaperSettleTimer = null;
        }
        macWallpaperSettleAttempts = 0;
    }

    // One bounded, timer-driven re-assert of the full-bleed frame after the wallpaper posture
    // lands: the simple-full-screen entry animates, and any residual clamping shows up a beat
    // later. Single-flight and capped so it can never loop (a resize-event-driven re-assert was
    // an infinite loop once — never schedule this off events).
    function scheduleMacWallpaperFrameSettleVerify() {
        if (macWallpaperSettleTimer) {
            clearTimeout(macWallpaperSettleTimer);
            macWallpaperSettleTimer = null;
        }
        if (macWallpaperSettleAttempts >= MAC_WALLPAPER_FRAME_SETTLE_MAX_ATTEMPTS) {
            return;
        }
        macWallpaperSettleTimer = setTimeout(() => {
            macWallpaperSettleTimer = null;
            const mainWindow = getMainWindow();
            if (!isMacWallpaperActive || macWallpaperPendingEnter || !mainWindow || mainWindow.isDestroyed()) {
                return;
            }
            if (mainWindow.isFullScreen()) {
                return; // a full-screen transition owns the frame; nothing to settle
            }
            macWallpaperSettleAttempts += 1;
            try {
                const target = getChosenOrPrimaryWallpaperDisplay().bounds;
                const current = mainWindow.getBounds();
                const frameMatches = current.x === target.x
                    && current.y === target.y
                    && current.width === target.width
                    && current.height === target.height;
                if (!frameMatches) {
                    applyMacWallpaperFrame(); // no-op when the frame already matches
                    applyMacAmbientLevel(); // the presentation change rewrites the level
                    scheduleMacWallpaperFrameSettleVerify();
                }
            } catch {
                // ignore
            }
            // The window may have moved to another display at the same size: the renderer reports no new
            // rects then, so the catchers follow the frame here.
            syncMacWallpaperHitPanels();
        }, MAC_WALLPAPER_FRAME_SETTLE_DELAY_MS);
    }

    // The wallpaper posture part of the entry: window locks, vibrancy drop, ambient level +
    // full-bleed frame, Dock auto-hide, interaction tap, stored flag + renderer notify. Runs
    // inline for an already-normal window, or exactly once after a full-screen exit has landed
    // (see enterMacWallpaperMode / deferMacWallpaperEnterUntilFullScreenExit) — never while the
    // exit animation is still in flight.
    /**
     * @param {ReturnType<typeof macWallpaperModule.createMacWallpaperController> | null} controller
     * @returns {boolean}
     */
    function applyMacWallpaperPosture(controller) {
        const mainWindow = getMainWindow();
        if (!controller || !isMacWallpaperActive || !mainWindow || mainWindow.isDestroyed()) {
            return false;
        }
        try {
            if (mainWindow.isFullScreen() || isMacSimpleFullScreen(mainWindow)) {
                return false; // the full-screen exit has not landed yet; the caller retries later
            }
            if (!macWallpaperSavedState) {
                // Deferred entry: capture the true normal state only now, once the full-screen exit
                // restored the window's own frame (capturing earlier, while native-fullscreen, records
                // the full-screen Space frame that exitMacWallpaperMode would then restore).
                macWallpaperSavedState = {
                    bounds: mainWindow.getBounds(),
                    resizable: mainWindow.isResizable(),
                    movable: mainWindow.isMovable(),
                    maximizable: mainWindow.isMaximizable(),
                    nativeBlurEnabled: store.get('enable_player_page_native_blur') === true,
                };
            }
            if (mainWindow.isMaximized()) {
                mainWindow.unmaximize();
            }
            mainWindow.setResizable(false);
            mainWindow.setMovable(false);
            // Wallpaper geometry is dictated by the display; stop persisting window bounds while it
            // spans the screen (same guard the Windows/X11 geometry windows use).
            mainWindow.__wallpaperGeometry = true;
            // vibrancy at the desktop layer renders behind the icons (the "wallpaper stuck" AppKit trap);
            // drop it for the session and restore it on exit if the user had native blur on.
            if (macWallpaperSavedState.nativeBlurEnabled) {
                try {
                    mainWindow.setVibrancy(null);
                } catch {
                    // ignore
                }
            }
            // Enter the full-bleed simple-full-screen frame BEFORE sinking the window: the
            // all-spaces + FullScreenAuxiliary collection behavior applied by applyMacAmbientLevel
            // makes macOS treat the window as a full-screen auxiliary surface whose content the
            // system insets below the menu bar (measured: an empty menu-bar strip on top of the
            // wallpaper) when it is set while the window is already in simple full screen.
            applyMacWallpaperFrame();
            applyMacAmbientLevel();
            // Hide the Dock while the wallpaper is up when the decision says so (default: only a bottom
            // Dock, overridable by an explicit user on/off). The window already spans the full display and
            // a visible Dock draws above it either way.
            if (shouldMacWallpaperAutohideDock(controller)) {
                void controller.setDockAutohide(true);
            }
            isMacWallpaperInteractionEnabled = store.get(WALLPAPER_FORWARD_MOUSE_SETTING_KEY) !== false;
            startMacWallpaperInteraction();
            store.set(WALLPAPER_MODE_SETTING_KEY, true);
            notifyMacWallpaperModeChanged();
            scheduleMacWallpaperFrameSettleVerify();
            return true;
        } catch (error) {
            console.warn('[WallpaperMac] enter wallpaper mode failed', error);
            try {
                exitMacWallpaperMode();
            } catch (exitError) {
                console.warn('[WallpaperMac] rollback after failed wallpaper posture failed', exitError);
            }
            return false;
        }
    }

    // Entering wallpaper mode while the window is in native (Space-based) full screen used to
    // sink the window while the exit animation was still in flight; Electron's simple-full-screen
    // frame then gets overridden by the tail of the native exit, leaving the window stuck at the
    // visible frame (a menu-bar strip of the real desktop shows through the translucent menu bar)
    // with the simple-full-screen flag already set and no later event to re-assert it — measured
    // on-device. The posture is therefore deferred until the exit has fully landed.
    // 'leave-full-screen' is the primary signal; a bounded poller is the fallback when the event
    // never arrives (e.g. an exit the system cancelled mid-flight).
    function deferMacWallpaperEnterUntilFullScreenExit() {
        const mainWindow = getMainWindow();
        if (!isMacWallpaperActive || !mainWindow || mainWindow.isDestroyed()) {
            return;
        }
        macWallpaperPendingEnter = true;
        macWallpaperEnterPollElapsed = 0;
        let leftFullScreenSeen = false;
        let masksClearSince = 0; // timestamp once both full-screen kinds report off
        const applyPosture = () => {
            const win = getMainWindow();
            if (!macWallpaperPendingEnter || !isMacWallpaperActive || !win || win.isDestroyed()) {
                return false;
            }
            if (win.isFullScreen() || isMacSimpleFullScreen(win)) {
                return false;
            }
            macWallpaperPendingEnter = false;
            if (macWallpaperEnterPollTimer) {
                clearTimeout(macWallpaperEnterPollTimer);
                macWallpaperEnterPollTimer = null;
            }
            macWallpaperEnterPollElapsed = 0;
            const controller = getMacWallpaperController();
            return applyMacWallpaperPosture(controller);
        };
        const onLeftFullScreen = () => {
            const win = getMainWindow();
            if (!macWallpaperPendingEnter || !win || win.isDestroyed()) {
                return;
            }
            leftFullScreenSeen = true;
            applyPosture();
        };
        mainWindow.once('leave-full-screen', onLeftFullScreen);
        if (mainWindow.isFullScreen()) {
            mainWindow.setFullScreen(false);
        }
        if (isMacSimpleFullScreen(mainWindow)) {
            mainWindow.setSimpleFullScreen(false);
        }
        const poll = () => {
            macWallpaperEnterPollTimer = null;
            const win = getMainWindow();
            if (!macWallpaperPendingEnter || !isMacWallpaperActive || !win || win.isDestroyed()) {
                return;
            }
            const nativeOn = win.isFullScreen();
            const simpleOn = isMacSimpleFullScreen(win);
            if (nativeOn || simpleOn) {
                masksClearSince = 0;
            } else if (masksClearSince === 0) {
                masksClearSince = Date.now();
            }
            // Apply once the exit has fully landed: the leave event, or masks clear AND stable for a
            // beat (the native exit animation can outlive the mask flip by a few hundred ms — applying
            // during it is exactly the stuck-frame state this deferral exists to avoid).
            if (!nativeOn && !simpleOn) {
                if (leftFullScreenSeen || Date.now() - masksClearSince >= 1000) {
                    applyPosture();
                    return; // the posture ran (or rolled back); stop polling
                }
            }
            macWallpaperEnterPollElapsed += MAC_WALLPAPER_FULLSCREEN_EXIT_POLL_MS;
            if (macWallpaperEnterPollElapsed >= MAC_WALLPAPER_FULLSCREEN_EXIT_MAX_WAIT_MS) {
                // The exit never settled: do not sink the window mid-transition (the exact failure this
                // deferral exists to avoid) — roll the mode back instead of leaving it half-entered.
                console.warn('[WallpaperMac] full-screen exit did not settle, wallpaper mode rolled back');
                macWallpaperPendingEnter = false;
                try {
                    exitMacWallpaperMode();
                } catch (error) {
                    console.warn('[WallpaperMac] rollback after deferred fullscreen timeout failed', error);
                }
                return;
            }
            macWallpaperEnterPollTimer = setTimeout(poll, MAC_WALLPAPER_FULLSCREEN_EXIT_POLL_MS);
        };
        macWallpaperEnterPollTimer = setTimeout(poll, MAC_WALLPAPER_FULLSCREEN_EXIT_POLL_MS);
    }

    function notifyMacWallpaperModeChanged() {
        refreshTrayMenu();
        // macOS switches wallpaper mode in place, not always through save-settings: every change ends here.
        refreshBackgroundThrottling();
        const mainWindow = getMainWindow();
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('wallpaper-mode-changed', getPublicSettings());
        }
    }

    // Input Monitoring is required to forward desktop clicks/hover into the wallpaper window. When it
    // is missing the renderer shows a toast pointing at System Settings (mirrors the Windows
    // wallpaper-transparent-refused prompt pattern).
    function notifyMacWallpaperInputMonitoringNeeded() {
        const mainWindow = getMainWindow();
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('wallpaper-input-monitor-requested', null);
        }
    }

    // Dock auto-hide during a wallpaper session is position-aware: the Dock is hidden only while it
    // sits at the bottom edge (where it overlaps the wallpaper's lower content); side Docks are never
    // touched. The stored on/off switch is the override — off disables even a bottom Dock. Whatever
    // the decision, exit/quit restore the user's original Dock state.
    /**
     * @param {ReturnType<typeof macWallpaperModule.createMacWallpaperController> | null} controller
     * @returns {boolean}
     */
    function shouldMacWallpaperAutohideDock(controller) {
        if (!controller) {
            return false;
        }
        if (store.get(WALLPAPER_MAC_AUTOHIDE_DOCK_SETTING_KEY) === false) {
            return false;
        }
        try {
            return controller.isDockAtBottom();
        } catch {
            return false;
        }
    }

    function enterMacWallpaperMode() {
        const mainWindow = getMainWindow();
        if (process.platform !== 'darwin' || !mainWindow || mainWindow.isDestroyed()) {
            return false;
        }
        if (isMacWallpaperActive) {
            return true;
        }
        // Every failure path below rolls the setting back: the renderer keys its chrome off of the
        // stored wallpaper_mode, so leaving a stale true would strip the titlebar controls from a
        // window that is not actually acting as a wallpaper.
        const revertStoredWallpaperMode = () => {
            store.set(WALLPAPER_MODE_SETTING_KEY, false);
            notifyMacWallpaperModeChanged();
        };
        const controller = getMacWallpaperController();
        if (!controller || !controller.isAvailable()) {
            console.warn('[WallpaperMac] FFI bridge unavailable, wallpaper mode stays off');
            revertStoredWallpaperMode();
            return false;
        }
        // Interactivity is the point of the mac wallpaper (the sunk window can only be reached through
        // the tap); refuse entry instead of leaving a dead, unclickable wallpaper behind the icons.
        if (!controller.hasPermission()) {
            try {
                controller.requestPermission(); // surfaces the macOS Input Monitoring prompt
            } catch {
                // ignore
            }
            notifyMacWallpaperInputMonitoringNeeded();
            revertStoredWallpaperMode();
            return false;
        }
        try {
            if (mainWindow.isMinimized()) {
                mainWindow.restore();
            }
            if (!mainWindow.isVisible()) {
                // The toggle can come from the tray while the window is hidden-to-tray; the wallpaper must
                // still appear. showInactive keeps focus on whatever the user is doing (the sunk window
                // never takes key focus anyway).
                try {
                    mainWindow.showInactive();
                } catch {
                    mainWindow.show();
                }
            }
            // Mark active BEFORE the mutating calls so a mid-setup throw is rolled back by
            // exitMacWallpaperMode (which clears the flag and restores whatever it can).
            setMacWallpaperActiveFlag(true);
            setMainWindowClickThroughEnabled(false);
            // Wallpaper mode owns the z-order (FFI level sink below the icons), so an always-on-top
            // preference cannot survive the session. Flip the STORED flag only — calling Electron's
            // setAlwaysOnTop here (or from the tray before the entry) poisons the simple-full-screen
            // presentation of this window (measured: content presented 33pt low, empty menu-bar
            // strip above the wallpaper).
            if (getMainWindowAlwaysOnTop()) {
                setMainWindowAlwaysOnTopFlag(false);
                store.set(settingKeys.MAIN_WINDOW_ALWAYS_ON_TOP_SETTING_KEY, false);
            }
            if (mainWindow.isFullScreen() || isMacSimpleFullScreen(mainWindow)) {
                // Leaving native (Space-based) full screen is async, and any geometry we set while the
                // exit animation is in flight gets overwritten by it — leaving the window stuck at the
                // visible frame (measured: menu-bar strip of real desktop above the wallpaper, no later
                // event to re-assert). Defer the whole posture until the exit has fully landed.
                deferMacWallpaperEnterUntilFullScreenExit();
                return true;
            }
            macWallpaperSavedState = {
                bounds: mainWindow.getBounds(),
                resizable: mainWindow.isResizable(),
                movable: mainWindow.isMovable(),
                maximizable: mainWindow.isMaximizable(),
                nativeBlurEnabled: store.get('enable_player_page_native_blur') === true,
            };
            return applyMacWallpaperPosture(controller);
        } catch (error) {
            console.warn('[WallpaperMac] enter wallpaper mode failed', error);
            try {
                exitMacWallpaperMode();
            } catch (exitError) {
                console.warn('[WallpaperMac] rollback after failed wallpaper entry failed', exitError);
            }
            return false;
        }
    }

    // Electron's simple-full-screen entry sets APP-LEVEL AutoHideDock|AutoHideMenuBar options
    // (they apply whenever this app is frontmost) and its exit restores the value captured at
    // entry. When a window is destroyed while still in simple full screen (window close /
    // transparent-toggle rebuild), no exit runs and the bits survive; the next session then
    // captures them as "the value to restore", stranding macOS in auto-hide every time this app
    // is focused. After every wallpaper teardown, clear exactly those two bits. Only ever called
    // once the window is restored/gone — never during a full-screen transition, and never with
    // the FullScreen bit (clearing that mid-transition made an earlier fix loop).
    function clearMacWallpaperAutoHideLeftovers() {
        const controller = getMacWallpaperController();
        if (!controller || typeof controller.clearAutoHidePresentationOptions !== 'function') {
            return false;
        }
        try {
            return controller.clearAutoHidePresentationOptions();
        } catch {
            return false;
        }
    }

    function exitMacWallpaperMode() {
        if (process.platform !== 'darwin') {
            return false;
        }
        const controller = getMacWallpaperController();
        // These are system/process state: they must be restored even when the window is already gone.
        if (macWallpaperTapRetryTimer) {
            clearTimeout(macWallpaperTapRetryTimer);
            macWallpaperTapRetryTimer = null;
        }
        if (macWallpaperDragTimer) {
            clearTimeout(macWallpaperDragTimer);
            macWallpaperDragTimer = null;
        }
        macWallpaperPendingDrag = null;
        isMacWallpaperInteractionEnabled = false;
        macWallpaperTapFailures = 0;
        // A deferred entry (full-screen exit still in flight) must not sink the window after a
        // toggle-off / rollback / window close; stop its timers and pending latch.
        clearMacWallpaperDeferredState();
        if (controller) {
            try {
                controller.stop();
            } catch (error) {
                console.warn('[WallpaperMac] stopping event tap during exit failed', error);
            }
            try {
                void controller.restoreDock();
            } catch (error) {
                console.warn('[WallpaperMac] restoring Dock during exit failed', error);
            }
        }
        const wasActive = isMacWallpaperActive;
        setMacWallpaperActiveFlag(false);
        macWallpaperHitRects = [];
        syncMacWallpaperHitPanels(); // takes the click catchers down
        const mainWindow = getMainWindow();
        if (!mainWindow || mainWindow.isDestroyed()) {
            macWallpaperSavedState = null;
            if (wasActive) {
                store.set(WALLPAPER_MODE_SETTING_KEY, false);
                notifyMacWallpaperModeChanged();
            }
            // A destroyed window never ran Electron's simple-full-screen exit, so the app-level
            // AutoHide bits it set on entry survive unless cleared here.
            clearMacWallpaperAutoHideLeftovers();
            return wasActive;
        }
        if (!wasActive) {
            clearMacWallpaperAutoHideLeftovers();
            return false;
        }
        try {
            if (controller) {
                controller.setLevel(mainWindow, controller.normalLevel());
            }
            try {
                mainWindow.setVisibleOnAllWorkspaces(false);
            } catch {
                // ignore
            }
            try {
                mainWindow.setIgnoreMouseEvents(false);
            } catch {
                // ignore
            }
            // Resolve the frame to restore BEFORE leaving simple full screen: Electron's simple-full-
            // screen exit animates the window back to the frame that was current when it ENTERED —
            // which is the clamped pre-wallpaper display frame (setBounds is clamped to the workArea
            // on macOS), not the user's window. Restoring the bounds after the exit call races and
            // loses to that animation, leaving the window at the clamped full-display frame (measured
            // on-device: (0, menuBarHeight, displayW, displayH) — bottom off-screen). Pointing the
            // exit at the real restore frame first (setBounds updates Electron's recorded original
            // frame) makes the exit animation land exactly there.
            /** @type {BoundsRect | null} */
            let macWallpaperRestoreBounds = null;
            if (macWallpaperSavedState) {
                // Entering wallpaper from native full screen records the full-display frame; macOS
                // restores the real pre-fullscreen frame only for the window itself, so fall back to the
                // persisted normal bounds when the saved frame looks like a full-display rect.
                macWallpaperRestoreBounds = macWallpaperSavedState.bounds;
                try {
                    const displayBounds = screen.getPrimaryDisplay().bounds;
                    const looksLikeFullDisplay = macWallpaperRestoreBounds.x === displayBounds.x
                        && macWallpaperRestoreBounds.y === displayBounds.y
                        && macWallpaperRestoreBounds.width === displayBounds.width
                        && macWallpaperRestoreBounds.height === displayBounds.height;
                    if (looksLikeFullDisplay) {
                        const storedNormal = getStoredWindowState();
                        if (storedNormal.bounds && !storedNormal.isMaximized) {
                            macWallpaperRestoreBounds = storedNormal.bounds;
                        }
                    }
                } catch {
                    // ignore
                }
            }
            if (isMacSimpleFullScreen(mainWindow)) {
                if (macWallpaperRestoreBounds) {
                    try {
                        // Updates Electron's recorded original frame so its exit animation lands here.
                        mainWindow.setBounds(macWallpaperRestoreBounds, false);
                    } catch {
                        // ignore
                    }
                }
                try {
                    mainWindow.setSimpleFullScreen(false);
                } catch (error) {
                    console.warn('[WallpaperMac] leaving simple full screen during exit failed', error);
                }
            }
            if (macWallpaperSavedState) {
                mainWindow.setResizable(macWallpaperSavedState.resizable);
                mainWindow.setMovable(macWallpaperSavedState.movable);
                // setResizable(false) + simple full screen flip maximizable as an AppKit side effect and
                // neither setter restores it; put it back explicitly (after setResizable, which rewrites
                // the zoom-button style mask).
                try {
                    mainWindow.setMaximizable(macWallpaperSavedState.maximizable);
                } catch {
                    // ignore
                }
                if (!isTransparentPlayerBackgroundEnabled() && store.get('enable_player_page_native_blur') === true) {
                    try {
                        mainWindow.setVibrancy('fullscreen-ui');
                    } catch {
                        // ignore
                    }
                }
            } else {
                mainWindow.setResizable(true);
                mainWindow.setMovable(true);
                try {
                    mainWindow.setMaximizable(true);
                } catch {
                    // ignore
                }
            }
            if (macWallpaperRestoreBounds) {
                mainWindow.setBounds(macWallpaperRestoreBounds, false);
            }
            // Restore the geometry guard only after the saved bounds are back, so the restore-induced
            // move/resize events cannot persist an intermediate geometry.
            mainWindow.__wallpaperGeometry = false;
            mainWindow.show();
            mainWindow.focus();
        } catch (error) {
            console.warn('[WallpaperMac] exit wallpaper mode restore issue', error);
        } finally {
            macWallpaperSavedState = null;
            store.set(WALLPAPER_MODE_SETTING_KEY, false);
            notifyMacWallpaperModeChanged();
            // Runs after Electron's simple-full-screen exit restored its (possibly stale) capture;
            // this is the last word on the app-level AutoHide bits.
            clearMacWallpaperAutoHideLeftovers();
        }
        return true;
    }

    // The transparent-background toggle rebuilds the main window (the `transparent` flag is fixed at
    // window creation), destroying the window the wallpaper session was sunk into. The session's
    // per-window state — level, geometry, click-through, saved state — dies with it, so re-assert the
    // full wallpaper posture on the replacement. Without this the window comes back as an ordinary
    // window while the stored wallpaper_mode stays on: the renderer keeps its wallpaper chrome but the
    // mode is visually gone (the in-place macOS path otherwise never rebuilds the window).
    function rebindMacWallpaperSessionToCurrentWindow() {
        const controller = getMacWallpaperController();
        if (process.platform !== 'darwin' || !isMacWallpaperActive || !controller || !controller.isAvailable()) {
            return false;
        }
        const mainWindow = getMainWindow();
        if (!mainWindow || mainWindow.isDestroyed()) {
            return false;
        }
        if (macWallpaperTapRetryTimer) {
            clearTimeout(macWallpaperTapRetryTimer);
            macWallpaperTapRetryTimer = null;
        }
        if (macWallpaperDragTimer) {
            clearTimeout(macWallpaperDragTimer);
            macWallpaperDragTimer = null;
        }
        macWallpaperPendingDrag = null;
        // The replacement window starts clean; drop any deferred-entry/settle timers the destroyed
        // window's session may still carry.
        clearMacWallpaperDeferredState();
        try {
            if (mainWindow.isMinimized()) {
                mainWindow.restore();
            }
            if (!mainWindow.isVisible()) {
                try {
                    mainWindow.showInactive();
                } catch {
                    mainWindow.show();
                }
            }
            // Capture the replacement's normal state before mutating it — the recorded state from the
            // destroyed wallpaper window describes a frame that no longer exists.
            macWallpaperSavedState = {
                bounds: mainWindow.getBounds(),
                resizable: mainWindow.isResizable(),
                movable: mainWindow.isMovable(),
                maximizable: mainWindow.isMaximizable(),
                nativeBlurEnabled: store.get('enable_player_page_native_blur') === true,
            };
            if (mainWindow.isMaximized()) {
                mainWindow.unmaximize();
            }
            if (isMacSimpleFullScreen(mainWindow)) {
                mainWindow.setSimpleFullScreen(false);
            }
            mainWindow.setResizable(false);
            mainWindow.setMovable(false);
            // The wallpaper frame is dictated by the display; never persist the replacement's geometry
            // while it spans the screen (same guard enterMacWallpaperMode sets).
            mainWindow.__wallpaperGeometry = true;
            // vibrancy at the desktop layer renders behind the icons (the "wallpaper stuck" AppKit trap);
            // drop it for the session and restore it on exit if the user had native blur on.
            if (macWallpaperSavedState.nativeBlurEnabled) {
                try {
                    mainWindow.setVibrancy(null);
                } catch {
                    // ignore
                }
            }
            // Frame first, then ambient — same order the posture uses (see applyMacWallpaperPosture).
            applyMacWallpaperFrame();
            applyMacAmbientLevel();
            if (shouldMacWallpaperAutohideDock(controller)) {
                void controller.setDockAutohide(true);
            }
            // Re-arm the tap against the replacement window. When interactivity was already disabled
            // this degrades gracefully instead of failing the rebind.
            startMacWallpaperInteraction();
            scheduleMacWallpaperFrameSettleVerify();
            return true;
        } catch (error) {
            console.warn('[WallpaperMac] re-sink wallpaper after window swap failed', error);
            return false;
        }
    }

    // Bare-desktop events only matter where the wallpaper window actually is. The tap is session-wide,
    // so on a multi-display setup the other screens' bare desktop would otherwise start gestures that
    // this window (spanning one display only) must never receive.
    /**
     * @param {number} x
     * @param {number} y
     * @returns {boolean}
     */
    function macWallpaperWindowHitTest(x, y) {
        const mainWindow = getMainWindow();
        if (!mainWindow || mainWindow.isDestroyed()) {
            return false;
        }
        try {
            const b = mainWindow.getBounds();
            return x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height;
        } catch {
            return false;
        }
    }

    // Toggle the "click the wallpaper directly" behaviour (default ON in wallpaper mode). Starts or
    // stops the listen-only mouse tap. Needs the Input Monitoring grant; until it is granted the
    // wallpaper stays on but non-interactive.
    function startMacWallpaperInteraction() {
        const controller = getMacWallpaperController();
        if (!isMacWallpaperActive || !controller || !controller.isAvailable()) {
            return false;
        }
        if (!isMacWallpaperInteractionEnabled) {
            controller.stop();
            return false;
        }
        if (!controller.hasPermission()) {
            try {
                controller.requestPermission();
            } catch {
                // ignore
            }
            isMacWallpaperInteractionEnabled = false;
            // The grant may have been revoked mid-session: catchers without a tap would leave the
            // controls dead to every click.
            syncMacWallpaperHitPanels();
            notifyMacWallpaperInputMonitoringNeeded();
            return false;
        }
        const started = controller.start(forwardMacWallpaperMouse, macWallpaperWindowHitTest);
        if (!started) {
            macWallpaperTapFailures += 1;
            if (macWallpaperTapFailures >= MAC_WALLPAPER_TAP_FAILURE_THRESHOLD) {
                // Repeated failure -> degrade to a non-interactive wallpaper instead of a retry loop.
                console.warn('[WallpaperMac] event tap keeps failing, wallpaper is now non-interactive');
                isMacWallpaperInteractionEnabled = false;
                controller.stop();
                syncMacWallpaperHitPanels();
                notifyMacWallpaperInputMonitoringNeeded();
                return false;
            }
            if (!macWallpaperTapRetryTimer) {
                macWallpaperTapRetryTimer = setTimeout(() => {
                    macWallpaperTapRetryTimer = null;
                    if (isMacWallpaperActive && isMacWallpaperInteractionEnabled) {
                        startMacWallpaperInteraction();
                    }
                }, MAC_WALLPAPER_TAP_RETRY_DELAY_MS);
                if (typeof macWallpaperTapRetryTimer.unref === 'function') {
                    macWallpaperTapRetryTimer.unref();
                }
            }
            return false;
        }
        macWallpaperTapFailures = 0;
        syncMacWallpaperHitPanels();
        return true;
    }

    function stopMacWallpaperInteraction() {
        isMacWallpaperInteractionEnabled = false;
        const controller = getMacWallpaperController();
        if (controller) {
            try {
                controller.stop();
            } catch {
                // ignore
            }
        }
        syncMacWallpaperHitPanels();
    }

    /**
     * @param {ReturnType<typeof macWallpaperModule.createMacWallpaperController>} controller
     */
    function getMacWallpaperHitPanels(controller) {
        if (!macWallpaperHitPanelsInstance) {
            const desktopLevel = controller.desktopLevel() ?? -2147483623;
            macWallpaperHitPanelsInstance = createMacWallpaperHitPanels({
                // One above the Finder icons (the wallpaper sits one below them): above the desktop,
                // below every normal window, the Dock and the menu bar.
                level: desktopLevel + 2,
                primaryHeight: () => screen.getPrimaryDisplay().bounds.height,
            });
        }
        return macWallpaperHitPanelsInstance;
    }

    // Stage Manager's switch and "hide desktop items", plus whether Folia holds the Accessibility
    // grant the click guard needs. Both cheap: CFPreferences and AXIsProcessTrusted, no child process.
    function readMacWallpaperStageState() {
        const stage = readStageManagerDesktop() || { enabled: false, hidesDesktopItems: false };
        return {
            enabled: stage.enabled === true,
            hidesDesktopItems: stage.hidesDesktopItems === true,
            trusted: stage.enabled === true && stage.hidesDesktopItems !== true && isAccessibilityTrusted(),
        };
    }

    // Packaged: Resources/libfolia_click_guard.dylib (built by packaging/macos/build-desktop-click-guard.mjs).
    // FOLIA_DESKTOP_CLICK_GUARD_PATH overrides it for local runs.
    function resolveMacDesktopClickGuardPath() {
        if (process.env.FOLIA_DESKTOP_CLICK_GUARD_PATH) {
            return process.env.FOLIA_DESKTOP_CLICK_GUARD_PATH;
        }
        return path.join(process.resourcesPath, 'libfolia_click_guard.dylib');
    }

    function getMacWallpaperClickGuard() {
        if (!macWallpaperClickGuardInstance) {
            macWallpaperClickGuardInstance = createMacDesktopClickGuard({ libraryPath: resolveMacDesktopClickGuardPath });
        }
        return macWallpaperClickGuardInstance;
    }

    // Stage Manager is on with the desktop icons shown and Folia lacks the Accessibility grant: clicks
    // on the bare wallpaper still send the stage aside. Asked once per session; never turns the
    // wallpaper off.
    function notifyMacWallpaperAccessibilitySuggested() {
        const mainWindow = getMainWindow();
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('wallpaper-accessibility-suggested', null);
        }
    }

    // Puts the click catchers over the controls the renderer last reported (or one over the whole
    // wallpaper while Stage Manager hides the desktop items), or takes them all down.
    // They are only up while the tap runs: a catcher takes the click away from Finder, and only the
    // tap hands it on to the wallpaper, so without it the controls would go dead.
    function syncMacWallpaperHitPanels() {
        if (process.platform !== 'darwin') {
            return;
        }
        const controller = getMacWallpaperController();
        const mainWindow = getMainWindow();
        const live = isMacWallpaperActive
            && isMacWallpaperInteractionEnabled
            && !macWallpaperPendingEnter
            && Boolean(controller)
            && Boolean(controller?.isRunning())
            && Boolean(mainWindow)
            && !mainWindow?.isDestroyed();
        if (!live || !controller || !mainWindow) {
            if (macWallpaperStageManagerTimer) {
                clearInterval(macWallpaperStageManagerTimer);
                macWallpaperStageManagerTimer = null;
            }
            if (macWallpaperClickGuardInstance) {
                macWallpaperClickGuardInstance.stop();
            }
            if (macWallpaperHitPanelsInstance) {
                macWallpaperHitPanelsInstance.clear();
            }
            return;
        }
        if (!macWallpaperStageManagerTimer) {
            macWallpaperStageState = readMacWallpaperStageState();
            macWallpaperStageManagerTimer = setInterval(() => {
                const next = readMacWallpaperStageState();
                const prev = macWallpaperStageState;
                if (next.enabled !== prev.enabled || next.hidesDesktopItems !== prev.hidesDesktopItems || next.trusted !== prev.trusted) {
                    macWallpaperStageState = next;
                    syncMacWallpaperHitPanels();
                }
            }, MAC_WALLPAPER_STAGE_MANAGER_POLL_MS);
            if (typeof macWallpaperStageManagerTimer.unref === 'function') {
                macWallpaperStageManagerTimer.unref();
            }
        }
        try {
            const bounds = mainWindow.getBounds();
            const frame = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
            const stage = macWallpaperStageState;
            const coversWhole = coversWholeWallpaper(stage);
            const wantsGuard = stage.enabled && !stage.hidesDesktopItems;
            let guardRunning = false;
            if (wantsGuard && stage.trusted) {
                guardRunning = getMacWallpaperClickGuard().start(frame);
            } else if (macWallpaperClickGuardInstance) {
                macWallpaperClickGuardInstance.stop();
            }
            // Granted while Folia was running: macOS can report the grant but refuse the tap until Folia
            // restarts. Same one-time hint, which says to restart Folia.
            const staleGrant = wantsGuard && stage.trusted && !guardRunning
                && macWallpaperClickGuardInstance?.lastFailure() === 'tap-failed';
            if (staleGrant && !macWallpaperAccessibilityHinted) {
                macWallpaperAccessibilityHinted = true;
                notifyMacWallpaperAccessibilitySuggested();
            }
            if (wantsGuard && !stage.trusted && !macWallpaperAccessibilityHinted
                && store.get(WALLPAPER_MAC_ACCESSIBILITY_ASKED_KEY) !== true) {
                macWallpaperAccessibilityHinted = true;
                store.set(WALLPAPER_MAC_ACCESSIBILITY_ASKED_KEY, true);
                getMacWallpaperClickGuard().requestAccess();
                notifyMacWallpaperAccessibilitySuggested();
            }
            const rects = coversWhole
                ? [frame]
                : toScreenHitRects(macWallpaperHitRects, bounds, mainWindow.webContents.getZoomFactor());
            getMacWallpaperHitPanels(controller).apply(rects);
        } catch (error) {
            console.warn('[WallpaperMac] hit panel sync failed', error);
        }
    }

    function flushMacWallpaperPendingDrag() {
        if (macWallpaperDragTimer) {
            clearTimeout(macWallpaperDragTimer);
            macWallpaperDragTimer = null;
        }
        if (!macWallpaperPendingDrag) {
            return;
        }
        const dragEvent = macWallpaperPendingDrag;
        macWallpaperPendingDrag = null;
        sendMacWallpaperMouseEvent(dragEvent);
    }

    // The tap only reports events it verified as bare-desktop, so nothing an app/Dock/window owns is
    // ever hijacked. Down/up/scroll pass through immediately; drag events are coalesced to the latest
    // position and flushed at ~display rate so the main -> renderer IPC does not flood.
    /**
     * @param {import('./macWallpaperController.cjs').MacTapForwardEvent} event
     */
    function forwardMacWallpaperMouse(event) {
        if (!isMacWallpaperActive || !isMacWallpaperInteractionEnabled) {
            return;
        }
        if (event.kind === 'drag' || event.kind === 'rdrag') {
            macWallpaperPendingDrag = event; // only the most recent position survives
            if (!macWallpaperDragTimer) {
                macWallpaperDragTimer = setTimeout(flushMacWallpaperPendingDrag, MAC_WALLPAPER_DRAG_FLUSH_MS);
            }
            return;
        }
        flushMacWallpaperPendingDrag(); // emit any pending move first (event order + final position)
        sendMacWallpaperMouseEvent(event);
    }

    // Inject one screen-space desktop mouse event into the wallpaper renderer via sendInputEvent
    // (the behind-icons window never receives these natively). Screen point -> window content point.
    /**
     * @param {import('./macWallpaperController.cjs').MacTapForwardEvent} event
     */
    function sendMacWallpaperMouseEvent(event) {
        const mainWindow = getMainWindow();
        if (!isMacWallpaperActive || !isMacWallpaperInteractionEnabled || !mainWindow || mainWindow.isDestroyed()) {
            return;
        }
        try {
            const bounds = mainWindow.getBounds();
            const x = Math.round(event.x - bounds.x);
            const y = Math.round(event.y - bounds.y);
            const webContents = mainWindow.webContents;
            switch (event.kind) {
                case 'down': {
                    // clickCount must be synthesised: injected events bypass the OS multi-click detector.
                    const now = Date.now();
                    const isDoubleClick = now - macWallpaperMouseDownAt.at < 500
                        && Math.abs(event.x - macWallpaperMouseDownAt.x) <= 8
                        && Math.abs(event.y - macWallpaperMouseDownAt.y) <= 8;
                    macWallpaperMouseDownAt = { at: now, x: event.x, y: event.y };
                    webContents.sendInputEvent({
                        type: 'mouseDown',
                        x,
                        y,
                        button: 'left',
                        clickCount: isDoubleClick ? 2 : 1,
                        modifiers: ['leftbuttondown'],
                    });
                    return;
                }
                case 'up':
                    webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
                    return;
                case 'drag': {
                    // Injected mouseMove events carry no button state of their own; the modifier is what
                    // keeps MouseEvent.buttons=1 so Chromium does not tear the drag down mid-gesture.
                    webContents.sendInputEvent({ type: 'mouseMove', x, y, modifiers: ['leftbuttondown'] });
                    return;
                }
                case 'rdrag': {
                    // Right-drag mirrors the left-drag case with the right-button modifier (buttons=2).
                    webContents.sendInputEvent({ type: 'mouseMove', x, y, modifiers: ['rightbuttondown'] });
                    return;
                }
                case 'rdown':
                    webContents.sendInputEvent({
                        type: 'mouseDown',
                        x,
                        y,
                        button: 'right',
                        clickCount: 1,
                        modifiers: ['rightbuttondown'],
                    });
                    return;
                case 'rup':
                    webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'right', clickCount: 1 });
                    return;
                case 'move': {
                    if (x < 0 || y < 0 || x > bounds.width || y > bounds.height) {
                        return; // nothing to hover outside the window
                    }
                    webContents.sendInputEvent({ type: 'mouseMove', x, y });
                    return;
                }
                case 'scroll': {
                    if (x < 0 || y < 0 || x > bounds.width || y > bounds.height) {
                        return;
                    }
                    // Quartz line deltas scale to CSS px for Chromium's mouseWheel (calibrated with the same
                    // multiplier the reference implementation uses on-device).
                    webContents.sendInputEvent({
                        type: 'mouseWheel',
                        x,
                        y,
                        deltaX: (event.dx || 0) * 16,
                        deltaY: (event.dy || 0) * 16,
                        canScroll: true,
                    });
                    return;
                }
                default:
                    break;
            }
        } catch {
            // ignore
        }
    }

    // Rebuilds the main window before a mac wallpaper entry (or after a session exits) so the
    // wallpaper always runs on a window that has never had its level touched through Electron's
    // setAlwaysOnTop — such a window cannot present simple full screen correctly anymore
    // (measured: content presented 33pt below the window top). The playback handoff carries
    // audio/visualizer state across the renderer reload; if wallpaper mode was turned back on
    // before the new window is ready, the recreate path re-sinks it.
    async function rebuildMainWindowForMacWallpaper() {
        try {
            const handoff = await requestWindowPlaybackHandoff();
            const mainWindow = getMainWindow();
            if (!mainWindow || mainWindow.isDestroyed()) {
                return;
            }
            recreateMainWindowWithTransparencyMode(isTransparentPlayerBackgroundEnabled(), handoff);
        } catch (error) {
            console.warn('[WallpaperMac] window rebuild for wallpaper failed', error);
        }
    }

    // Runtime change (save-settings IPC): relaunch the whole process so the new mode takes effect.
    // The store value is already written by the save-settings handler before this runs.
    /**
     * @param {boolean} nextEnabled
     * @param {number | null} [expectedGeneration]
     */
    async function relaunchForWallpaperModeChange(nextEnabled, expectedGeneration = null) {
        // macOS: in-place toggle — the live window is sunk/raised with no relaunch and no window
        // rebuild, so the renderer (and its audio / visualizer state) survives untouched.
        if (process.platform === 'darwin') {
            if (expectedGeneration !== null && expectedGeneration !== wallpaperModeRelaunchGeneration) {
                return;
            }
            if (nextEnabled) {
                // A window whose level was ever touched through Electron's setAlwaysOnTop cannot
                // present simple full screen correctly anymore (measured: content 33pt low, empty
                // menu-bar strip above the wallpaper — sticky for the life of the window). Rebuild
                // it so the entry runs on a fresh window, like the always-correct startup path.
                // 带系统红绿灯的窗口同样重建：壁纸模式要完全无边框的窗口，这时设置已写入，重建出来的就没有红绿灯。
                // 进不去（桥不可用、没有输入监控权限）或还在原生全屏时不重建，见 nativeTrafficLights.cjs。
                const mainWindow = getMainWindow();
                const hasLiveWindow = Boolean(mainWindow && !mainWindow.isDestroyed());
                const wallpaperController = getMacWallpaperController();
                const rebuildForTrafficLights = Boolean(
                    hasLiveWindow && mainWindow && shouldRebuildBeforeMacWallpaper({
                        nativeTrafficLights: mainWindow.__nativeTrafficLights === true,
                        canEnterWallpaper: Boolean(wallpaperController && wallpaperController.isAvailable() && wallpaperController.hasPermission()),
                        fullscreen: mainWindow.isFullScreen(),
                    }),
                );
                if (hasLiveWindow && mainWindow && (mainWindow.__macAlwaysOnTopElectronTouched === true || rebuildForTrafficLights)) {
                    await rebuildMainWindowForMacWallpaper();
                }
                enterMacWallpaperMode();
            } else {
                exitMacWallpaperMode();
                // 壁纸会话用的是无边框窗口；开着「原生红绿灯」时退出后重建一次，红绿灯才回得来。
                const mainWindow = getMainWindow();
                if (mainWindow && !mainWindow.isDestroyed() && shouldRebuildAfterMacWallpaper({
                    settingEnabled: readStoredBoolean(settingKeys.USE_NATIVE_MAC_TRAFFIC_LIGHTS_SETTING_KEY, false),
                    nativeTrafficLights: mainWindow.__nativeTrafficLights === true,
                })) {
                    await rebuildMainWindowForMacWallpaper();
                }
            }
            return;
        }
        // Windows: the window must be RECREATED with the wallpaper option set, not just re-parented.
        // A normal window is built with thickFrame:true; once the helper parents it into the WorkerW,
        // Chromium keeps the client-frame compensation it computed at creation, and the rendered
        // content sits inside a ~10px gap (measured at 150% scaling). Startup with the setting on
        // creates the window borderless (thickFrame:false) and has no gap — so the runtime toggle
        // recreates the window to match, and the playback handoff carries the session across the
        // renderer reload.
        if (process.platform === 'win32') {
            const handoff = await requestWindowPlaybackHandoff();
            if (expectedGeneration !== null && expectedGeneration !== wallpaperModeRelaunchGeneration) {
                return;
            }
            if (!nextEnabled) {
                // Release the helper before its hwnd is destroyed (the recreate path would only kill it).
                await new Promise((resolve) => {
                    let settled = false;
                    const done = () => {
                        if (!settled) {
                            settled = true;
                            resolve(undefined);
                        }
                    };
                    const safety = setTimeout(done, 500);
                    if (typeof safety.unref === 'function') {
                        safety.unref();
                    }
                    const hadHelper = windowsWallpaper.detach({
                        onDetached: () => {
                            clearTimeout(safety);
                            done();
                        },
                    });
                    if (!hadHelper) {
                        clearTimeout(safety);
                        done();
                    }
                });
            }
            if (!nextEnabled) {
                // The session is over: the next entry re-derives its monitor from wherever the app window
                // then is, rather than from where this wallpaper session ran.
                windowsWallpaperTarget.clear();
            }
            recreateMainWindowWithTransparencyMode(isTransparentPlayerBackgroundEnabled(), handoff);
            return;
        }
        if (nextEnabled) {
            if (isWallpaperWrapped()) {
                return; // already a wallpaper session, nothing to do
            }
            if (process.env.WAYLAND_DISPLAY) {
                void launchWrappedSelf({
                    onError: () => {
                        setMainWindowClickThroughEnabled(false);
                        const mainWindow = getMainWindow();
                        if (mainWindow && !mainWindow.isDestroyed()) {
                            mainWindow.webContents.send('wallpaper-mode-changed', getPublicSettings());
                        }
                    },
                });
            } else {
                wallpaperWatchdog.relaunchSelfNormal(); // X11: plain relaunch; the fresh window picks up type:'desktop'
            }
        } else {
            wallpaperWatchdog.relaunchSelfNormal();
        }
    }

    // Coalesce rapid UI toggles into one relaunch. The generation check also prevents a stale
    // handoff request from launching an older mode after the user changes the switch again.
    /**
     * @param {boolean} nextEnabled
     */
    function scheduleWallpaperModeRelaunch(nextEnabled) {
        wallpaperModeRelaunchGeneration += 1;
        const generation = wallpaperModeRelaunchGeneration;
        if (wallpaperModeRelaunchTimer) {
            clearTimeout(wallpaperModeRelaunchTimer);
        }

        wallpaperModeRelaunchTimer = setTimeout(() => {
            wallpaperModeRelaunchTimer = null;
            void (async () => {
                // Windows detaches/recreates the window in place (no process relaunch); the playback
                // handoff inside keeps the session alive across the renderer reload.
                if (process.platform === 'win32') {
                    if (generation !== wallpaperModeRelaunchGeneration) {
                        return;
                    }
                    await relaunchForWallpaperModeChange(nextEnabled, generation);
                    return;
                }
                if (process.platform === 'darwin') {
                    // macOS switches in place — no handoff, no relaunch; the window is never destroyed.
                    if (generation !== wallpaperModeRelaunchGeneration) {
                        return;
                    }
                    await relaunchForWallpaperModeChange(nextEnabled, generation);
                    return;
                }
                await requestWindowPlaybackHandoff();
                if (generation !== wallpaperModeRelaunchGeneration) {
                    return;
                }
                await relaunchForWallpaperModeChange(nextEnabled);
            })().catch((/** @type {unknown} */ error) => {
                console.warn('[Wallpaper] scheduled wallpaper mode relaunch failed', error);
            });
        }, 300);
    }

    function cancelScheduledWallpaperModeRelaunch() {
        wallpaperModeRelaunchGeneration += 1;
        if (wallpaperModeRelaunchTimer) {
            clearTimeout(wallpaperModeRelaunchTimer);
            wallpaperModeRelaunchTimer = null;
        }
        return wallpaperModeRelaunchGeneration;
    }

    /**
     * @param {boolean} enabled
     */
    function setMacWallpaperInteractionEnabled(enabled) {
        if (!isMacWallpaperActive) {
            return;
        }
        isMacWallpaperInteractionEnabled = enabled;
        if (isMacWallpaperInteractionEnabled) {
            startMacWallpaperInteraction();
        } else {
            stopMacWallpaperInteraction();
        }
    }

    /**
     * @param {unknown} rects
     */
    function setMacWallpaperHitRects(rects) {
        macWallpaperHitRects = Array.isArray(rects) ? rects.slice(0, MAX_HIT_PANELS) : [];
        syncMacWallpaperHitPanels();
    }

    /**
     * @param {boolean} enabled
     */
    function handleMacAutohideDockSettingChanged(enabled) {
        if (!isMacWallpaperActive) {
            return;
        }
        const macController = getMacWallpaperController();
        if (!macController) {
            return;
        }
        if (enabled) {
            try {
                if (macController.isDockAtBottom()) {
                    void macController.setDockAutohide(true);
                }
            } catch {
                // ignore
            }
        } else {
            void macController.restoreDock();
        }
    }

    function handleBeforeQuit() {
        // Detach (graceful) instead of killing: the helper un-parents the window from the WorkerW
        // and repaints the layer before the window is destroyed — a window torn down while still
        // parented leaves its last frame stuck on the desktop. killHelper() is the fallback for
        // anything that races the graceful path (the helper also self-detaches on stdin EOF).
        windowsWallpaper.detach();
        // macOS wallpaper: stop the event tap and restore the Dock. Tap/level state dies with the
        // process, but the Dock is SYSTEM state — the async restore chain could be cut short by the
        // process exiting mid-way, so restore synchronously (execFileSync + killall Dock).
        if (process.platform === 'darwin') {
            if (macWallpaperTapRetryTimer) {
                clearTimeout(macWallpaperTapRetryTimer);
                macWallpaperTapRetryTimer = null;
            }
            if (macWallpaperDragTimer) {
                clearTimeout(macWallpaperDragTimer);
                macWallpaperDragTimer = null;
            }
            macWallpaperPendingDrag = null;
            setMacWallpaperActiveFlag(false);
            isMacWallpaperInteractionEnabled = false;
            macWallpaperSavedState = null;
            const macController = getMacWallpaperController();
            if (macWallpaperStageManagerTimer) {
                clearInterval(macWallpaperStageManagerTimer);
                macWallpaperStageManagerTimer = null;
            }
            if (macWallpaperClickGuardInstance) {
                macWallpaperClickGuardInstance.stop();
            }
            if (macWallpaperHitPanelsInstance) {
                macWallpaperHitPanelsInstance.destroy();
            }
            if (macController) {
                try {
                    macController.stop();
                } catch (error) {
                    console.warn('[WallpaperMac] stopping event tap before quit failed', error);
                }
                try {
                    macController.restoreDockSync();
                } catch (error) {
                    console.warn('[WallpaperMac] restoring Dock before quit failed', error);
                }
            }
        }
    }

    return {
        isWallpaperModeEnabled,
        isWallpaperModeSupportedPlatform,
        isX11WallpaperMode,
        isWallpaperWrapped,
        isWindowsWallpaperMode,
        isMacWallpaperMode,
        isMacWallpaperActive: () => isMacWallpaperActive,
        isMacWallpaperPendingEnter: () => macWallpaperPendingEnter,
        getWallpaperWindowsAttachMode,
        isWindowsWallpaperTransparentSupported,
        needsWindowsWallpaperTransparencyRebuild,
        resolveWallpaperHelperPath,
        refreshWindowsDesktopWallpaper,
        getMainWindowNativeHwnd,
        getWallpaperTargetBounds,
        getX11WallpaperBounds,
        getWallpaperDisplaysState,
        notifyWallpaperDisplaysChanged,
        buildWallpaperDisplayTrayItem,
        applyWallpaperDisplayChoice,
        setWallpaperDisplayChoice,
        launchWrappedSelf,
        wallpaperWatchdog,
        windowsWallpaper,
        windowsWallpaperTarget,
        rebuildWindowsWallpaperSession,
        relaunchForWallpaperModeChange,
        scheduleWallpaperModeRelaunch,
        cancelScheduledWallpaperModeRelaunch,
        getMacWallpaperController,
        applyMacAmbientLevel,
        applyMacWallpaperFrame,
        notifyMacWallpaperModeChanged,
        enterMacWallpaperMode,
        exitMacWallpaperMode,
        rebindMacWallpaperSessionToCurrentWindow,
        startMacWallpaperInteraction,
        stopMacWallpaperInteraction,
        setMacWallpaperInteractionEnabled,
        setMacWallpaperHitRects,
        syncMacWallpaperHitPanels,
        handleMacAutohideDockSettingChanged,
        handleBeforeQuit,
    };
}

module.exports = {
    WALLPAPER_MODE_SETTING_KEY,
    WALLPAPER_ENTRY_CONFIRMED_SETTING_KEY,
    WALLPAPER_FORWARD_MOUSE_SETTING_KEY,
    WALLPAPER_ZGUARD_SETTING_KEY,
    WALLPAPER_MAC_AUTOHIDE_DOCK_SETTING_KEY,
    WALLPAPER_MAC_ACCESSIBILITY_ASKED_KEY,
    WALLPAPER_WINDOWS_ATTACH_MODE_KEY,
    createWallpaperHost,
};
