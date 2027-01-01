const { contextBridge, ipcRenderer, webFrame, webUtils } = require('electron');

/** @typedef {import('electron').IpcRendererEvent} IpcRendererEvent */
/** @typedef {(payload: unknown) => void} PayloadCallback */
/** @typedef {() => void} VoidCallback */

contextBridge.exposeInMainWorld('electron', {
    webUtils: {
        // File.path was removed in modern Electron; this is the supported way to
        // resolve the OS path of a dropped file from the renderer.
        getPathForFile: (/** @type {File} */ file) => webUtils.getPathForFile(file),
    },
    // Beat This! on the CPU, automix's fallback when the renderer's GPU path cannot run. Returns null
    // whenever the weights are not there, which is the browser build's permanent answer.
    runBeatThis: (/** @type {unknown} */ chunks) => ipcRenderer.invoke('automix-beat-this', chunks),
    // The same model's WebGPU export ({ weights, manifest }) for the renderer's own GPU runtime, or null.
    getBeatThisGpuWeights: (/** @type {unknown} */ model) => ipcRenderer.invoke('automix-beat-this-gpu-weights', model),
    getHtdemucsGpuWeights: () => ipcRenderer.invoke('automix-beat-this-gpu-weights', 'htdemucs'),
    // The performance check (electron/perfCheck.cjs): open its window, read every process's memory, hand
    // the chosen settings to the main window, and, in the main window, receive them.
    openPerfCheck: () => ipcRenderer.invoke('perf-check-open'),
    getPerfCheckMetrics: () => ipcRenderer.invoke('perf-check-metrics'),
    applyPerfCheckChoice: (/** @type {unknown} */ choice) => ipcRenderer.invoke('perf-check-apply', choice),
    logPerfCheck: (/** @type {unknown} */ text) => ipcRenderer.invoke('perf-check-log', text),
    finishPerfCheck: () => ipcRenderer.invoke('perf-check-done'),
    onPerfCheckState: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} state */
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('perf-check-state', listener);
        return () => ipcRenderer.removeListener('perf-check-state', listener);
    },
    onPerfCheckApply: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} choice */
        const listener = (_event, choice) => callback(choice);
        ipcRenderer.on('perf-check-apply', listener);
        return () => ipcRenderer.removeListener('perf-check-apply', listener);
    },
    separateStems: (/** @type {unknown} */ request) => ipcRenderer.invoke('automix-htdemucs', request),
    // Whether automix is switched on. While it is, the analysis worker keeps htdemucs loaded; switching
    // it off releases it. See electron/analysis/host.cjs.
    // (From the PR #750 re-review, 2026-10-19: not kept while it is on any more - the worker releases
    // htdemucs a minute after each run - and switching it off still releases it at once.)
    setAutomixEnabled: (/** @type {unknown} */ enabled) => ipcRenderer.send('automix-enabled', enabled === true),
    // Which weights exist, answered without loading them. See the handler for why the settings page
    // is not allowed to infer this from "am I running in Electron".
    getAutomixModelsPresent: () => ipcRenderer.invoke('automix-models-present'),
    // One-way stage marks from the automix session into the runtime log. See services/automix/diag.ts.
    diagMark: (/** @type {unknown} */ text) => ipcRenderer.send('automix-diag', text),
    // The scene engine's room sound (Steam Audio): SceneAcousticsApi of src/services/sceneSound/acousticsTypes.ts.
    // See electron/acoustics/host.cjs.
    sceneAcoustics: {
        available: () => ipcRenderer.invoke('scene-acoustics-available'),
        computeRoom: (/** @type {unknown} */ request) => ipcRenderer.invoke('scene-acoustics-compute', request),
    },
    // A small picture of a scene's surface, to light the scene by it. See electron/scenes/screenCapture.cjs.
    sceneScreen: {
        capture: (/** @type {unknown} */ request) => ipcRenderer.invoke('scene-screen-capture', request),
    },
    // Old automix models left in the folder an earlier version let the listener choose. See main.cjs.
    checkLegacyModels: () => ipcRenderer.invoke('legacy-models-check'),
    resolveLegacyModels: (/** @type {unknown} */ action) => ipcRenderer.invoke('legacy-models-resolve', action),
    openLegacyModelsFolder: () => ipcRenderer.invoke('legacy-models-open'),
    // Developer debug module: the runtime log and the memory monitor. See electron/debug/debugHost.cjs.
    debugGetState: () => ipcRenderer.invoke('debug-get-state'),
    debugSetState: (/** @type {unknown} */ patch) => ipcRenderer.invoke('debug-set-state', patch),
    debugOpenLogs: (/** @type {unknown} */ which) => ipcRenderer.invoke('debug-open-logs', which),
    // Batched by the caller - one message per line would cost more than the logging it records.
    debugWriteRuntimeLines: (/** @type {unknown} */ lines) => ipcRenderer.send('debug-runtime-lines', lines),
    // The main process's console lines, for the log panel: what was said so far, then each burst.
    onDebugMainLines: (/** @type {PayloadCallback} */ callback) => {
        // After a reload the window is still listed from its last page, and a burst sent to it can
        // arrive ahead of the backlog this page asks for, which holds the same lines.
        let caughtUp = false;
        /** @param {IpcRendererEvent} _event @param {unknown} lines @param {unknown} isBacklog */
        const listener = (_event, lines, isBacklog) => {
            caughtUp ||= isBacklog === true;
            if (caughtUp) callback(lines);
        };
        ipcRenderer.on('debug-main-lines', listener);
        ipcRenderer.send('debug-main-lines-ready');
        return () => ipcRenderer.removeListener('debug-main-lines', listener);
    },
    /**
     * What only this process can answer about itself.
     *
     * `app.getAppMetrics()` reports `privateBytes` on Windows and nowhere else - it is guarded
     * `#if IS_WIN` in Chromium. `ProcessMemoryInfo.private` has no such guard, and on macOS the
     * docs say it is the MORE meaningful of the two figures, because in-memory page compression
     * makes the resident set there smaller than the memory actually in use. The catch is that it
     * only ever describes the calling process, which is why this is asked of the renderer rather
     * than read off the metrics table.
     */
    debugRendererMemory: async () => {
        try {
            const memory = await process.getProcessMemoryInfo();
            const blink = process.getBlinkMemoryInfo();
            return {
                pid: process.pid,
                privateKB: memory.private,
                sharedKB: memory.shared,
                blinkAllocatedKB: blink.allocated,
            };
        } catch {
            return null;
        }
    },
    debugReportRendererMemory: (/** @type {unknown} */ report) => ipcRenderer.send('debug-renderer-memory', report),
    onDebugMemorySample: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} sample */
        const listener = (_event, sample) => callback(sample);
        ipcRenderer.on('debug-memory-sample', listener);
        return () => ipcRenderer.removeListener('debug-memory-sample', listener);
    },
    platform: process.platform,
    isLinuxX11: process.platform === 'linux' && !process.env.WAYLAND_DISPLAY,
    // 原生毛玻璃：Windows 的 Acrylic 背景材质要 Windows 11 22H2（build 22621）起才有，Win10 上设了也无效。
    nativeBlurSupported: (() => {
        if (process.platform === 'linux') return false;
        if (process.platform !== 'win32') return true;
        const getSystemVersion = /** @type {(() => string) | undefined} */ (Reflect.get(process, 'getSystemVersion'));
        const build = Number((typeof getSystemVersion === 'function' ? getSystemVersion() : '').split('.')[2]);
        return Number.isFinite(build) && build >= 22621;
    })(),
    getSettings: () => ipcRenderer.invoke('get-settings'),
    saveSettings: (/** @type {unknown} */ key, /** @type {unknown} */ value) => ipcRenderer.invoke('save-settings', key, value),
    onWallpaperModeChanged: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} settings */
        const listener = (_event, settings) => callback(settings);
        ipcRenderer.on('wallpaper-mode-changed', listener);
        return () => ipcRenderer.removeListener('wallpaper-mode-changed', listener);
    },
    onWallpaperTransparentRefused: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} settings */
        const listener = (_event, settings) => callback(settings);
        ipcRenderer.on('wallpaper-transparent-refused', listener);
        return () => ipcRenderer.removeListener('wallpaper-transparent-refused', listener);
    },
    onWallpaperEntryRequested: (/** @type {VoidCallback} */ callback) => {
        const listener = () => callback();
        ipcRenderer.on('wallpaper-entry-requested', listener);
        return () => ipcRenderer.removeListener('wallpaper-entry-requested', listener);
    },
    onWallpaperInputMonitorRequested: (/** @type {VoidCallback} */ callback) => {
        const listener = () => callback();
        ipcRenderer.on('wallpaper-input-monitor-requested', listener);
        return () => ipcRenderer.removeListener('wallpaper-input-monitor-requested', listener);
    },
    onWallpaperAccessibilitySuggested: (/** @type {VoidCallback} */ callback) => {
        const listener = () => callback();
        ipcRenderer.on('wallpaper-accessibility-suggested', listener);
        return () => ipcRenderer.removeListener('wallpaper-accessibility-suggested', listener);
    },
    getGpuPreferenceState: () => ipcRenderer.invoke('gpu-preference-state'),
    getWallpaperDisplays: () => ipcRenderer.invoke('wallpaper-displays-get'),
    setWallpaperDisplay: (/** @type {unknown} */ displayId) => ipcRenderer.invoke('wallpaper-display-set', displayId),
    onWallpaperDisplaysChanged: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} state */
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('wallpaper-displays-changed', listener);
        return () => ipcRenderer.removeListener('wallpaper-displays-changed', listener);
    },
    setWallpaperHitRegions: (/** @type {unknown} */ rects) => ipcRenderer.send('wallpaper-hit-regions', rects),
    setPlaybackDisplaySleepBlockingActive: (/** @type {unknown} */ active) => ipcRenderer.invoke('playback-display-sleep-set-active', active),
    getBackgroundThrottlingState: () => ipcRenderer.invoke('background-throttling-get'),
    onBackgroundThrottlingChanged: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} state */
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('background-throttling-changed', listener);
        return () => ipcRenderer.removeListener('background-throttling-changed', listener);
    },
    setAppLocale: (/** @type {unknown} */ localeKey) => ipcRenderer.invoke('set-app-locale', localeKey),
    getCacheDirectory: () => ipcRenderer.invoke('get-cache-directory'),
    chooseCacheDirectory: () => ipcRenderer.invoke('choose-cache-directory'),
    resetCacheDirectory: () => ipcRenderer.invoke('reset-cache-directory'),
    getUpdateStatus: () => ipcRenderer.invoke('updates-get-status'),
    checkForUpdates: () => ipcRenderer.invoke('updates-check'),
    markUpdateSeen: (/** @type {unknown} */ version) => ipcRenderer.invoke('updates-mark-seen', version),
    openUpdateReleasePage: (/** @type {unknown} */ version) => ipcRenderer.invoke('updates-open-release-page', version),
    openExternalUrl: (/** @type {unknown} */ url) => ipcRenderer.invoke('open-external-url', url),
    downloadUpdate: () => ipcRenderer.invoke('updates-download'),
    quitAndInstallUpdate: () => ipcRenderer.invoke('updates-quit-and-install'),
    onUpdateStatusChanged: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} status */
        const listener = (_event, status) => callback(status);
        ipcRenderer.on('update-status-changed', listener);
        return () => ipcRenderer.removeListener('update-status-changed', listener);
    },
    getAudioCache: (/** @type {unknown} */ cacheKey) => ipcRenderer.invoke('get-audio-cache', cacheKey),
    hasAudioCache: (/** @type {unknown} */ cacheKey) => ipcRenderer.invoke('has-audio-cache', cacheKey),
    saveAudioCache: (/** @type {unknown} */ cacheKey, /** @type {unknown} */ data, /** @type {unknown} */ mimeType, /** @type {unknown} */ limitBytes) => ipcRenderer.invoke('save-audio-cache', cacheKey, data, mimeType, limitBytes),
    setMediaCacheLimit: (/** @type {unknown} */ limitBytes) => ipcRenderer.invoke('set-media-cache-limit', limitBytes),
    removeAudioCache: (/** @type {unknown} */ cacheKey, /** @type {unknown} */ size) => ipcRenderer.invoke('remove-audio-cache', cacheKey, size),
    getAudioCacheUsage: () => ipcRenderer.invoke('get-audio-cache-usage'),
    getAudioCacheStats: () => ipcRenderer.invoke('get-audio-cache-stats'),
    clearAudioCache: () => ipcRenderer.invoke('clear-audio-cache'),
    requestTranscodeFallback: (/** @type {unknown} */ request) => ipcRenderer.invoke('transcode-fallback-request', request),
    cancelTranscodeFallback: (/** @type {unknown} */ requestId) => ipcRenderer.invoke('transcode-fallback-cancel', requestId),
    getCoverCache: (/** @type {unknown} */ cacheKey) => ipcRenderer.invoke('get-cover-cache', cacheKey),
    saveCoverCache: (/** @type {unknown} */ cacheKey, /** @type {unknown} */ data, /** @type {unknown} */ mimeType) => ipcRenderer.invoke('save-cover-cache', cacheKey, data, mimeType),
    removeCoverCache: (/** @type {unknown} */ cacheKey) => ipcRenderer.invoke('remove-cover-cache', cacheKey),
    getCoverCacheUsage: () => ipcRenderer.invoke('get-cover-cache-usage'),
    clearCoverCache: () => ipcRenderer.invoke('clear-cover-cache'),
    hasLocalCoverAsset: (/** @type {unknown} */ assetId) => ipcRenderer.invoke('has-local-cover-asset', assetId),
    saveLocalCoverAsset: (/** @type {unknown} */ assetId, /** @type {unknown} */ data, /** @type {unknown} */ mimeType) => ipcRenderer.invoke('save-local-cover-asset', assetId, data, mimeType),
    removeLocalCoverAsset: (/** @type {unknown} */ assetId) => ipcRenderer.invoke('remove-local-cover-asset', assetId),
    removeLocalCoverAssets: (/** @type {unknown} */ assetIds) => ipcRenderer.invoke('remove-local-cover-assets', assetIds),
    clearLocalCoverAssets: () => ipcRenderer.invoke('clear-local-cover-assets'),
    generateTheme: (/** @type {unknown} */ lyricsText, /** @type {unknown} */ options) => ipcRenderer.invoke('generate-theme', lyricsText, options),
    segmentLyrics: (/** @type {unknown} */ lines) => ipcRenderer.invoke('segment-lyrics', lines),
    testAiConnection: (/** @type {unknown} */ settings) => ipcRenderer.invoke('ai-test-connection', settings),
    listAiModels: (/** @type {unknown} */ settings) => ipcRenderer.invoke('ai-list-models', settings),
    fetchLyricProxy: (/** @type {unknown} */ url, /** @type {unknown} */ init) => ipcRenderer.invoke('lyric-proxy-fetch', url, init),
    getLoginDiagnostics: (/** @type {unknown} */ providerId) => ipcRenderer.invoke('get-login-diagnostics', providerId),
    runLoginSelfCheck: (/** @type {unknown} */ providerId) => ipcRenderer.invoke('run-login-self-check', providerId),
    minimizeWindow: () => ipcRenderer.invoke('window-minimize'),
    toggleMaximizeWindow: () => ipcRenderer.invoke('window-toggle-maximize'),
    toggleFullscreenWindow: () => ipcRenderer.invoke('window-toggle-fullscreen'),
    closeWindow: () => ipcRenderer.invoke('window-close'),
    quitApp: () => ipcRenderer.invoke('app-quit'),
    isWindowMaximized: () => ipcRenderer.invoke('window-is-maximized'),
    isWindowFullscreen: () => ipcRenderer.invoke('window-is-fullscreen'),
    hasNativeTrafficLights: () => ipcRenderer.invoke('window-has-native-traffic-lights'),
    setTrafficLightsVisible: (/** @type {unknown} */ visible) => ipcRenderer.invoke('window-set-traffic-lights-visible', visible),
    onWindowFullscreenChanged: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} fullscreen */
        const listener = (_event, fullscreen) => callback(fullscreen);
        ipcRenderer.on('window-fullscreen-changed', listener);
        return () => ipcRenderer.removeListener('window-fullscreen-changed', listener);
    },
    getWindowTransparentMode: () => ipcRenderer.invoke('window-get-transparent-mode'),
    setWindowTransparentMode: (/** @type {unknown} */ enabled, /** @type {unknown} */ handoff) => ipcRenderer.invoke('window-set-transparent-mode', enabled, handoff),
    consumeWindowPlaybackHandoff: () => ipcRenderer.invoke('window-playback-handoff-consume'),
    submitWindowPlaybackHandoff: (/** @type {unknown} */ requestId, /** @type {unknown} */ handoff) => ipcRenderer.invoke('window-playback-handoff-submit', requestId, handoff),
    onWindowPlaybackHandoffRequested: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} payload */
        const listener = (_event, payload) => callback(payload);
        ipcRenderer.on('window-playback-handoff-requested', listener);
        return () => ipcRenderer.removeListener('window-playback-handoff-requested', listener);
    },
    setNativeTheme: (/** @type {unknown} */ themeSource) => ipcRenderer.invoke('window-set-native-theme', themeSource),
    setKeyCaptureActive: (/** @type {unknown} */ active) => ipcRenderer.send('key-capture-active', active === true),
    getMainWindowClickThroughEnabled: () => ipcRenderer.invoke('window-get-click-through'),
    setMainWindowClickThroughEnabled: (/** @type {unknown} */ enabled) => ipcRenderer.invoke('window-set-click-through', enabled),
    // 界面缩放（#1264）。webFrame 的缩放只算这一个窗口，不像 webContents.setZoomFactor 按源传给同源的遥控窗口。
    setPageZoomFactor: (/** @type {unknown} */ factor) => {
        const value = Number(factor);
        if (Number.isFinite(value) && value >= 0.25 && value <= 5) webFrame.setZoomFactor(value);
    },
    getPageZoomFactor: () => webFrame.getZoomFactor(),
    setMainWindowClickThroughUnlockHover: (/** @type {unknown} */ active, /** @type {unknown} */ viewportWidth, /** @type {unknown} */ coordinates, /** @type {unknown} */ side) => ipcRenderer.invoke('window-set-click-through-unlock-hover', active, viewportWidth, coordinates, side),
    getMainWindowAlwaysOnTop: () => ipcRenderer.invoke('window-get-always-on-top'),
    setMainWindowAlwaysOnTop: (/** @type {unknown} */ enabled) => ipcRenderer.invoke('window-set-always-on-top', enabled),
    onMainWindowClickThroughChanged: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} state */
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('main-window-click-through-changed', listener);
        return () => ipcRenderer.removeListener('main-window-click-through-changed', listener);
    },
    getObsBrowserSourceStatus: () => ipcRenderer.invoke('obs-browser-source-get-status'),
    setObsBrowserSourceEnabled: (/** @type {unknown} */ enabled) => ipcRenderer.invoke('obs-browser-source-set-enabled', enabled),
    regenerateObsBrowserSourceToken: () => ipcRenderer.invoke('obs-browser-source-regenerate-token'),
    publishObsBrowserSourceConfig: (/** @type {unknown} */ config) => ipcRenderer.invoke('obs-browser-source-publish-config', config),
    publishObsBrowserSourceClock: (/** @type {unknown} */ clock) => ipcRenderer.invoke('obs-browser-source-publish-clock', clock),
    publishObsBrowserSourceAudio: (/** @type {unknown} */ audio) => ipcRenderer.invoke('obs-browser-source-publish-audio', audio),
    getLyricApiStatus: () => ipcRenderer.invoke('lyric-api-get-status'),
    setLyricApiEnabled: (/** @type {unknown} */ enabled) => ipcRenderer.invoke('lyric-api-set-enabled', enabled),
    publishLyricApiData: (/** @type {unknown} */ lyrics, /** @type {unknown} */ offset, /** @type {unknown} */ clipStartMs) => ipcRenderer.invoke('lyric-api-publish', lyrics, offset, clipStartMs),
    onLyricApiStatusChanged: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} status */
        const listener = (_event, status) => callback(status);
        ipcRenderer.on('lyric-api-status-changed', listener);
        return () => ipcRenderer.removeListener('lyric-api-status-changed', listener);
    },
    getDiscordPresenceStatus: () => ipcRenderer.invoke('discord-presence-get-status'),
    publishDiscordPresenceSnapshot: (/** @type {unknown} */ snapshot) => ipcRenderer.invoke('discord-presence-publish-snapshot', snapshot),
    getPlaybackSyncBridgeStatus: () => ipcRenderer.invoke('playback-sync-bridge-get-status'),
    getVoiceInputPauseStatus: () => ipcRenderer.invoke('voice-input-pause-get-status'),
    onVoiceInputStateChanged: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} state */
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('voice-input-state-changed', listener);
        return () => ipcRenderer.removeListener('voice-input-state-changed', listener);
    },
    onPlaybackSyncBridgeStatusChanged: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} status */
        const listener = (_event, status) => callback(status);
        ipcRenderer.on('playback-sync-bridge-status-changed', listener);
        return () => ipcRenderer.removeListener('playback-sync-bridge-status-changed', listener);
    },
    onDiscordPresenceStatusChanged: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} status */
        const listener = (_event, status) => callback(status);
        ipcRenderer.on('discord-presence-status-changed', listener);
        return () => ipcRenderer.removeListener('discord-presence-status-changed', listener);
    },
    onObsBrowserSourceStatusChanged: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} status */
        const listener = (_event, status) => callback(status);
        ipcRenderer.on('obs-browser-source-status-changed', listener);
        return () => ipcRenderer.removeListener('obs-browser-source-status-changed', listener);
    },
    getGlobalShortcutBackend: () => ipcRenderer.invoke('global-shortcuts-backend'),
    setGlobalShortcuts: (/** @type {unknown} */ accelerators) => ipcRenderer.invoke('global-shortcuts-set', accelerators),
    onGlobalShortcut: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} accelerator */
        const listener = (_event, accelerator) => callback(accelerator);
        ipcRenderer.on('global-shortcut-triggered', listener);
        return () => ipcRenderer.removeListener('global-shortcut-triggered', listener);
    },
    updateTaskbarControls: (/** @type {unknown} */ state) => ipcRenderer.invoke('thumbar-update-buttons', state),
    onTaskbarControl: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} action */
        const listener = (_event, action) => callback(action);
        ipcRenderer.on('thumbar-action', listener);
        return () => ipcRenderer.removeListener('thumbar-action', listener);
    },
    openRemoteControl: () => ipcRenderer.invoke('remote-control-open'),
    toggleRemoteControl: () => ipcRenderer.invoke('remote-control-toggle'),
    closeRemoteControl: () => ipcRenderer.invoke('remote-control-close'),
    getRemoteControlAlwaysOnTop: () => ipcRenderer.invoke('remote-control-get-always-on-top'),
    setRemoteControlAlwaysOnTop: (/** @type {unknown} */ alwaysOnTop) => ipcRenderer.invoke('remote-control-set-always-on-top', alwaysOnTop),
    getRemoteControlWindowSettings: () => ipcRenderer.invoke('remote-control-get-window-settings'),
    onRemoteControlWindowSettingsChanged: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} settings */
        const listener = (_event, settings) => callback(settings);
        ipcRenderer.on('remote-control-window-settings-changed', listener);
        return () => ipcRenderer.removeListener('remote-control-window-settings-changed', listener);
    },
    getRemoteControlPointerInside: () => ipcRenderer.invoke('remote-control-get-pointer-inside'),
    setRemoteControlQueueExpansion: (/** @type {unknown} */ wantedHeight, /** @type {unknown} */ options) => ipcRenderer.invoke('remote-control-set-queue-expansion', wantedHeight, options),
    onRemoteControlPointerInside: (/** @type {(inside: boolean) => void} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} inside */
        const listener = (_event, inside) => callback(Boolean(inside));
        ipcRenderer.on('remote-control-pointer-inside', listener);
        return () => ipcRenderer.removeListener('remote-control-pointer-inside', listener);
    },
    publishRemoteControlSnapshot: (/** @type {unknown} */ snapshot) => ipcRenderer.invoke('remote-control-publish-snapshot', snapshot),
    getRemoteControlSnapshot: () => ipcRenderer.invoke('remote-control-get-snapshot'),
    sendRemoteControlCommand: (/** @type {unknown} */ command) => ipcRenderer.invoke('remote-control-send-command', command),
    onRemoteControlCommand: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} command */
        const listener = (_event, command) => callback(command);
        ipcRenderer.on('remote-control-command', listener);
        return () => ipcRenderer.removeListener('remote-control-command', listener);
    },
    onRemoteControlSnapshot: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} snapshot */
        const listener = (_event, snapshot) => callback(snapshot);
        ipcRenderer.on('remote-control-snapshot', listener);
        return () => ipcRenderer.removeListener('remote-control-snapshot', listener);
    },
    chooseVideoExportPath: (/** @type {unknown} */ defaultName, /** @type {unknown} */ extension, /** @type {unknown} */ displayName) => ipcRenderer.invoke('video-export-choose-path', defaultName, extension, displayName),
    reportDevicePixelRatio: (/** @type {unknown} */ ratio) => ipcRenderer.invoke('report-device-pixel-ratio', ratio),
    prepareVideoExportWindow: (/** @type {unknown} */ size) => ipcRenderer.invoke('video-export-prepare-window', size),
    restoreVideoExportWindow: () => ipcRenderer.invoke('video-export-restore-window'),
    openVideoExportFile: (/** @type {unknown} */ exportToken) => ipcRenderer.invoke('video-export-open-file', exportToken),
    appendVideoExportChunk: (/** @type {unknown} */ sessionId, /** @type {unknown} */ data) => ipcRenderer.invoke('video-export-append-chunk', sessionId, data),
    finishVideoExportFile: (/** @type {unknown} */ sessionId) => ipcRenderer.invoke('video-export-finish-file', sessionId),
    abortVideoExportFile: (/** @type {unknown} */ sessionId) => ipcRenderer.invoke('video-export-abort-file', sessionId),
    // The transparent export through the user's full ffmpeg (electron/alphaExport/).
    getVideoExportFfmpegStatus: (/** @type {unknown} */ refresh) => ipcRenderer.invoke('video-export-ffmpeg-status', refresh === true),
    chooseVideoExportFfmpeg: () => ipcRenderer.invoke('video-export-ffmpeg-choose'),
    clearVideoExportFfmpeg: () => ipcRenderer.invoke('video-export-ffmpeg-clear'),
    startAlphaVideoExport: (/** @type {unknown} */ request) => ipcRenderer.invoke('video-export-alpha-start', request),
    cancelAlphaVideoExport: () => ipcRenderer.invoke('video-export-alpha-cancel'),
    onAlphaVideoExportProgress: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} progress */
        const listener = (_event, progress) => callback(progress);
        ipcRenderer.on('video-export-alpha-progress', listener);
        return () => ipcRenderer.removeListener('video-export-alpha-progress', listener);
    },
    getStageStatus: () => ipcRenderer.invoke('stage-get-status'),
    setStageEnabled: (/** @type {unknown} */ enabled) => ipcRenderer.invoke('stage-set-enabled', enabled),
    regenerateStageToken: () => ipcRenderer.invoke('stage-regenerate-token'),
    clearStageState: () => ipcRenderer.invoke('stage-clear-state'),
    completeStageExternalPlayRequest: (/** @type {unknown} */ result) => ipcRenderer.invoke('stage-complete-external-play', result),
    publishStagePlayerSnapshot: (/** @type {unknown} */ snapshot, /** @type {unknown} */ options) => ipcRenderer.invoke('stage-publish-player-snapshot', snapshot, options),
    completeStagePlayerControlRequest: (/** @type {unknown} */ result) => ipcRenderer.invoke('stage-complete-player-control', result),
    completeStagePlayerQueueRequest: (/** @type {unknown} */ result) => ipcRenderer.invoke('stage-complete-player-queue', result),
    completeStagePlayerSearchRequest: (/** @type {unknown} */ result) => ipcRenderer.invoke('stage-complete-player-search', result),
    onStageSessionUpdated: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} status */
        const listener = (_event, status) => callback(status);
        ipcRenderer.on('stage-session-updated', listener);
        return () => ipcRenderer.removeListener('stage-session-updated', listener);
    },
    onStageSessionCleared: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} status */
        const listener = (_event, status) => callback(status);
        ipcRenderer.on('stage-session-cleared', listener);
        return () => ipcRenderer.removeListener('stage-session-cleared', listener);
    },
    // POST /stage/lyrics/clock: an external player's position for the lyrics session on screen.
    onStageLyricsClockUpdated: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} update */
        const listener = (_event, update) => callback(update);
        ipcRenderer.on('stage-lyrics-clock-updated', listener);
        return () => ipcRenderer.removeListener('stage-lyrics-clock-updated', listener);
    },
    onStageExternalPlayRequest: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} request */
        const listener = (_event, request) => callback(request);
        ipcRenderer.on('stage-external-play-request', listener);
        return () => ipcRenderer.removeListener('stage-external-play-request', listener);
    },
    onStagePlayerControlRequest: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} request */
        const listener = (_event, request) => callback(request);
        ipcRenderer.on('stage-player-control-request', listener);
        return () => ipcRenderer.removeListener('stage-player-control-request', listener);
    },
    onStagePlayerQueueRequest: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} request */
        const listener = (_event, request) => callback(request);
        ipcRenderer.on('stage-player-queue-request', listener);
        return () => ipcRenderer.removeListener('stage-player-queue-request', listener);
    },
    onStagePlayerSearchRequest: (/** @type {PayloadCallback} */ callback) => {
        /** @param {IpcRendererEvent} _event @param {unknown} request */
        const listener = (_event, request) => callback(request);
        ipcRenderer.on('stage-player-search-request', listener);
        return () => ipcRenderer.removeListener('stage-player-search-request', listener);
    },
    debugGetRenderedFonts: (/** @type {unknown} */ selector) => ipcRenderer.invoke('debug-get-rendered-fonts', selector),
    mods: {
        listMods: () => ipcRenderer.invoke('folia-mods:list'),
        setModEnabled: (/** @type {unknown} */ modId, /** @type {unknown} */ enabled) => ipcRenderer.invoke('folia-mods:set-enabled', modId, enabled),
        reloadMods: () => ipcRenderer.invoke('folia-mods:reload'),
        invokeModRpc: (/** @type {unknown} */ modId, /** @type {unknown} */ name, /** @type {unknown} */ args) => ipcRenderer.invoke('folia-mods:rpc', modId, name, args),
        invokeModStorage: (/** @type {unknown} */ modId, /** @type {unknown} */ operation, /** @type {unknown} */ key, /** @type {unknown} */ value) => ipcRenderer.invoke('folia-mods:storage', modId, operation, key, value),
        invokeModSecrets: (/** @type {unknown} */ modId, /** @type {unknown} */ operation, /** @type {unknown} */ key, /** @type {unknown} */ value) => ipcRenderer.invoke('folia-mods:secrets', modId, operation, key, value),
        invokeModNetFetch: (/** @type {unknown} */ modId, /** @type {unknown} */ url, /** @type {unknown} */ init) => ipcRenderer.invoke('folia-mods:net-fetch', modId, url, init),
        invokeModPickFile: (/** @type {unknown} */ modId, /** @type {unknown} */ accept, /** @type {unknown} */ persist) => ipcRenderer.invoke('folia-mods:pick-file', modId, accept, persist),
        invokeModRestoreFile: (/** @type {unknown} */ modId, /** @type {unknown} */ grantId) => ipcRenderer.invoke('folia-mods:restore-file', modId, grantId),
        invokeModReleaseFile: (/** @type {unknown} */ modId, /** @type {unknown} */ grantId) => ipcRenderer.invoke('folia-mods:release-file', modId, grantId),
        cancelExport: () => ipcRenderer.invoke('folia-mods:export-cancel'),
        pushRuntimeSnapshot: (/** @type {unknown} */ snapshot) => ipcRenderer.invoke('folia-mods:push-runtime-snapshot', snapshot),
        getFfmpegStatus: () => ipcRenderer.invoke('folia-mods:ffmpeg-status'),
        openModsDirectory: () => ipcRenderer.invoke('folia-mods:open-directory'),
        installModFromZip: (/** @type {unknown} */ zipPath) => ipcRenderer.invoke('folia-mods:install-zip', zipPath),
        // Folium 2.0: install a zip the main process asks for (Settings → Sources), and the community mods switch
        // (the main process confirms turning it on).
        installModFromPickedZip: () => ipcRenderer.invoke('folia-mods:install-zip-picked'),
        setCommunityMods: (/** @type {unknown} */ enabled) => ipcRenderer.invoke('folia-mods:set-community', enabled),
        getModStorageUsage: (/** @type {unknown} */ modId) => ipcRenderer.invoke('folia-mods:storage-usage', modId),
        clearModCache: (/** @type {unknown} */ modId) => ipcRenderer.invoke('folia-mods:clear-cache', modId),
        getModCallStats: () => ipcRenderer.invoke('folia-mods:call-stats'),
        reportModsStartSettled: () => ipcRenderer.invoke('folia-mods:start-settled'),
        reportModsStartAlive: () => ipcRenderer.invoke('folia-mods:start-alive'),
        // Folium 2.0: each source's state (enabled / matching / disabled) and its "clear data".
        getSourceStates: () => ipcRenderer.invoke('folia-mods:source-states'),
        setSourceState: (/** @type {unknown} */ sourceId, /** @type {unknown} */ state) => ipcRenderer.invoke('folia-mods:set-source-state', sourceId, state),
        answerSourcesOnboarding: (/** @type {unknown} */ choices) => ipcRenderer.invoke('folia-mods:answer-sources-onboarding', choices),
        describeSourceData: (/** @type {unknown} */ sourceId) => ipcRenderer.invoke('folia-mods:source-data', sourceId),
        getSourceStorageUsage: (/** @type {unknown} */ sourceId) => ipcRenderer.invoke('folia-mods:source-usage', sourceId),
        clearSourceData: (/** @type {unknown} */ sourceId) => ipcRenderer.invoke('folia-mods:clear-source-data', sourceId),
        confirmModOverride: (/** @type {unknown} */ modId) => ipcRenderer.invoke('folia-mods:confirm-override', modId),
        assignSourceClaim: (/** @type {unknown} */ shortId, /** @type {unknown} */ modId) => ipcRenderer.invoke('folia-mods:assign-source-claim', shortId, modId),
        reportSourcesRegistered: (/** @type {unknown} */ modId, /** @type {unknown} */ registered, /** @type {unknown} */ clientUrl) => ipcRenderer.invoke('folia-mods:sources-registered', modId, registered, clientUrl),
        // Folium 2.1: uninstall (to the trash), loading mods past an expired `folia` range, and the mod market.
        uninstallMod: (/** @type {unknown} */ modId) => ipcRenderer.invoke('folia-mods:uninstall', modId),
        allowExpiredModRange: (/** @type {unknown} */ modIds) => ipcRenderer.invoke('folia-mods:allow-expired-range', modIds),
        revokeExpiredModRange: (/** @type {unknown} */ modId) => ipcRenderer.invoke('folia-mods:revoke-expired-range', modId),
        getMarketCatalog: (/** @type {unknown} */ options) => ipcRenderer.invoke('folia-mods:market-catalog', options),
        getMarketReadme: (/** @type {unknown} */ url) => ipcRenderer.invoke('folia-mods:market-readme', url),
        installFromMarket: (/** @type {unknown} */ modId) => ipcRenderer.invoke('folia-mods:market-install', modId),
        onMarketProgress: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} progress */
            const listener = (_event, progress) => callback(progress);
            ipcRenderer.on('folia-mods:market-progress', listener);
            return () => ipcRenderer.removeListener('folia-mods:market-progress', listener);
        },
        onModsStateChanged: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} mods */
            const listener = (_event, mods) => callback(mods);
            ipcRenderer.on('folia-mods:state-changed', listener);
            return () => ipcRenderer.removeListener('folia-mods:state-changed', listener);
        },
        onExportProgress: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} progress */
            const listener = (_event, progress) => callback(progress);
            ipcRenderer.on('folia-mods:export-progress', listener);
            return () => ipcRenderer.removeListener('folia-mods:export-progress', listener);
        },
        onModLog: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} entry */
            const listener = (_event, entry) => callback(entry);
            ipcRenderer.on('folia-mods:log', listener);
            return () => ipcRenderer.removeListener('folia-mods:log', listener);
        },
        onModRpcMessage: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} message */
            const listener = (_event, message) => callback(message);
            ipcRenderer.on('folia-mods:rpc-message', listener);
            return () => ipcRenderer.removeListener('folia-mods:rpc-message', listener);
        },
        onModSecretChanged: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} change */
            const listener = (_event, change) => callback(change);
            ipcRenderer.on('folia-mods:secret-changed', listener);
            return () => ipcRenderer.removeListener('folia-mods:secret-changed', listener);
        },
        onSourceStatesChanged: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} payload */
            const listener = (_event, payload) => callback(payload);
            ipcRenderer.on('folia-mods:source-states-changed', listener);
            return () => ipcRenderer.removeListener('folia-mods:source-states-changed', listener);
        },
        // The community mods switch changed (in any window): the others show it without a restart.
        onCommunityModsChanged: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} payload */
            const listener = (_event, payload) => callback(payload);
            ipcRenderer.on('folia-mods:community-changed', listener);
            return () => ipcRenderer.removeListener('folia-mods:community-changed', listener);
        },
        onSourcesStopping: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} payload */
            const listener = (_event, payload) => callback(payload);
            ipcRenderer.on('folia-mods:sources-stopping', listener);
            return () => ipcRenderer.removeListener('folia-mods:sources-stopping', listener);
        },
    },
    hifi: {
        getRuntimeStatus: () => ipcRenderer.invoke('hifi:get-runtime-status'),
        detectRuntime: () => ipcRenderer.invoke('hifi:detect-runtime'),
        pickRuntimePath: () => ipcRenderer.invoke('hifi:pick-runtime-path'),
        installRuntime: () => ipcRenderer.invoke('hifi:install-runtime'),
        cancelInstall: () => ipcRenderer.invoke('hifi:cancel-install'),
        configure: (/** @type {unknown} */ config) => ipcRenderer.invoke('hifi:configure', config),
        listDevices: () => ipcRenderer.invoke('hifi:list-devices'),
        load: (/** @type {unknown} */ request) => ipcRenderer.invoke('hifi:load', request),
        play: () => ipcRenderer.invoke('hifi:play'),
        pause: () => ipcRenderer.invoke('hifi:pause'),
        seek: (/** @type {unknown} */ positionSec) => ipcRenderer.invoke('hifi:seek', positionSec),
        stop: () => ipcRenderer.invoke('hifi:stop'),
        setLoopFile: (/** @type {unknown} */ loop) => ipcRenderer.invoke('hifi:set-loop-file', loop),
        preloadNext: (/** @type {unknown} */ request) => ipcRenderer.invoke('hifi:preload-next', request),
        clearNext: () => ipcRenderer.invoke('hifi:clear-next'),
        getSnapshot: () => ipcRenderer.invoke('hifi:get-snapshot'),
        probeOutput: () => ipcRenderer.invoke('hifi:probe-output'),
        respondRead: (/** @type {unknown} */ readId, /** @type {unknown} */ response) => ipcRenderer.invoke('hifi:read-result', readId, response),
        // Linux：HiFi 在放时主进程登记的 MPRIS（electron/hifi/mpris/）。
        setMprisState: (/** @type {unknown} */ state) => ipcRenderer.invoke('hifi:mpris-state', state),
        setMprisArtwork: (/** @type {unknown} */ trackKey, /** @type {unknown} */ artwork) => ipcRenderer.invoke('hifi:mpris-artwork', trackKey, artwork),
        onMprisCommand: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} command */
            const listener = (_event, command) => callback(command);
            ipcRenderer.on('hifi:mpris-command', listener);
            return () => ipcRenderer.removeListener('hifi:mpris-command', listener);
        },
        onMprisStatus: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} status */
            const listener = (_event, status) => callback(status);
            ipcRenderer.on('hifi:mpris-status', listener);
            return () => ipcRenderer.removeListener('hifi:mpris-status', listener);
        },
        onState: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} state */
            const listener = (_event, state) => callback(state);
            ipcRenderer.on('hifi:state', listener);
            return () => ipcRenderer.removeListener('hifi:state', listener);
        },
        onClock: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} update */
            const listener = (_event, update) => callback(update);
            ipcRenderer.on('hifi:clock', listener);
            return () => ipcRenderer.removeListener('hifi:clock', listener);
        },
        onError: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} hifiError */
            const listener = (_event, hifiError) => callback(hifiError);
            ipcRenderer.on('hifi:error', listener);
            return () => ipcRenderer.removeListener('hifi:error', listener);
        },
        onInstallProgress: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} progress */
            const listener = (_event, progress) => callback(progress);
            ipcRenderer.on('hifi:install-progress', listener);
            return () => ipcRenderer.removeListener('hifi:install-progress', listener);
        },
        onReadRequest: (/** @type {PayloadCallback} */ callback) => {
            /** @param {IpcRendererEvent} _event @param {unknown} request */
            const listener = (_event, request) => callback(request);
            ipcRenderer.on('hifi:read', listener);
            return () => ipcRenderer.removeListener('hifi:read', listener);
        },
    },
});
