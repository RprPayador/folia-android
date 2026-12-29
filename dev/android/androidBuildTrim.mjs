import path from 'node:path';

// dev/android/androidBuildTrim.mjs
// Android Web 构建专属裁剪：移除仅限桌面端/Electron 的 HTML 入口，并在 Android 构建期将仅桌面端使用的懒加载宿主模块替换为轻量空壳。

const VIRTUAL_STUB_PREFIX = '\0folia-android-desktop-stub:';

const EMPTY_STAGE_CONTROLLER_STUB = [
    'const NOOP = () => {};',
    'const ASYNC_NOOP = async () => {};',
    'const ZERO = () => 0;',
    'const EMPTY_DEBUG_INFO = Object.freeze({',
    '    lastQuerySource: \'idle\',',
    '    lastQueryStatus: \'idle\',',
    '    lastResponseProgressMs: null,',
    '    lastResponseRttMs: null,',
    '    lastCandidateTimeSec: null,',
    '    lastDisplayTimeSec: null,',
    '    lastDriftSec: null,',
    '    lastError: null,',
    '});',
    'const EMPTY_PLAYERS = Object.freeze([]);',
    'const MAIN_SNAPSHOT_REF = { current: null };',
    'const STAGE_LYRICS_CLOCK_REF = { current: { startTimeSec: 0, endTimeSec: 0, baseTimeSec: 0, startedAtMs: null } };',
    'const STAGE_CONTROLLER_RESULT = {',
    '    stageStatus: null,',
    '    setStageStatus: NOOP,',
    '    stageSource: null,',
    '    stageActiveEntryKind: null,',
    '    stageLyricsSession: null,',
    '    stageMediaSession: null,',
    '    nowPlayingConnectionStatus: \'disabled\',',
    '    nowPlayingTrack: null,',
    '    nowPlayingLyricPayload: null,',
    '    nowPlayingProgressMs: 0,',
    '    nowPlayingProgressQuality: \'coarse\',',
    '    nowPlayingPaused: true,',
    '    nowPlayingDebugInfo: EMPTY_DEBUG_INFO,',
    '    isNowPlayingStageActive: false,',
    '    isPlayerCapStageActive: false,',
    '    getPlayerCapDisplayTime: ZERO,',
    '    playerCapConnectionStatus: \'disabled\',',
    '    playerCapPlayers: EMPTY_PLAYERS,',
    '    mainPlaybackSnapshotRef: MAIN_SNAPSHOT_REF,',
    '    stageLyricsClockRef: STAGE_LYRICS_CLOCK_REF,',
    '    resetNowPlayingClock: NOOP,',
    '    syncStageLyricsClock: NOOP,',
    '    getSyntheticStageLyricsTime: ZERO,',
    '    syncNowPlayingClock: NOOP,',
    '    getNowPlayingDisplayTime: ZERO,',
    '    loadStageSessionIntoPlayback: ASYNC_NOOP,',
    '    restoreStagePlaybackHandoff: ASYNC_NOOP,',
    '    clearPersistedStagePlaybackCache: ASYNC_NOOP,',
    '    openStagePlayer: NOOP,',
    '    leaveStagePlayback: ASYNC_NOOP,',
    '    interruptStagePlaybackForMainTransition: NOOP,',
    '    clearStagePlaybackSession: NOOP,',
    '};',
    'export function useStagePlaybackController() { return STAGE_CONTROLLER_RESULT; }',
    '',
].join('\n');

const EMPTY_MOD_MARKET_STORE_STUB = [
    'const NOOP = () => {};',
    'const ASYNC_NOOP = async () => {};',
    'const ASYNC_REFUSED = async () => ({ ok: false });',
    'const STATE = {',
    '    catalog: null,',
    '    loading: false,',
    '    error: null,',
    '    stale: false,',
    '    fetchedAt: null,',
    '    progress: {},',
    '    readmes: {},',
    '    updateCount: 0,',
    '    autoCheck: false,',
    '    requestedQuery: null,',
    '    requestQuery: NOOP,',
    '    takeRequestedQuery: () => null,',
    '    load: ASYNC_NOOP,',
    '    loadReadme: ASYNC_NOOP,',
    '    install: ASYNC_REFUSED,',
    '    updateAll: async () => [],',
    '    uninstall: ASYNC_REFUSED,',
    '    allowExpired: ASYNC_REFUSED,',
    '    revokeExpired: ASYNC_REFUSED,',
    '    setAutoCheck: NOOP,',
    '};',
    'export const MOD_UPDATE_CHECK_KEY = \'folia_mod_update_check\';',
    'export const MOD_UPDATE_CHECKED_AT_KEY = \'folia_mod_update_checked_at\';',
    'export const useModMarketStore = Object.assign(',
    '    (selector) => (typeof selector === \'function\' ? selector(STATE) : STATE),',
    '    { getState: () => STATE, setState: NOOP, subscribe: () => NOOP },',
    ');',
    'export const startModUpdateCheck = () => NOOP;',
    '',
].join('\n');

const EMPTY_QUEUE_REPLACE_UNDO_STUB = [
    'const NOOP = () => {};',
    'const STATE = { modId: null };',
    'export const useFoliumQueueUndoStore = Object.assign(',
    '    (selector) => (typeof selector === \'function\' ? selector(STATE) : STATE),',
    '    { getState: () => STATE, setState: NOOP, subscribe: () => NOOP },',
    ');',
    'export const setFoliumQueueUndoWriter = NOOP;',
    'export const holdFoliumQueueUndo = () => false;',
    'export const promptFoliumQueueReplaced = NOOP;',
    'export const undoFoliumQueueReplace = () => false;',
    'export const resetFoliumQueueUndoForTest = NOOP;',
    '',
].join('\n');

const EMPTY_SCRATCHPAD_PLAYBACK_STUB = [
    'const NOOP = () => {};',
    'const EMPTY_PLAYBACK = { playNow: NOOP, enqueue: NOOP, enqueueAll: NOOP, replaceQueue: NOOP, seek: NOOP };',
    'const EMPTY_QUEUE = { playSong: NOOP, setOrder: NOOP, shuffle: NOOP };',
    'export const useScratchpadPlayback = () => EMPTY_PLAYBACK;',
    'export const useScratchpadQueuePort = () => EMPTY_QUEUE;',
    '',
].join('\n');

/**
 * 仅在桌面端或非 Android 模式下挂载、在 Android WebView 构建中无需产出的模块清单。
 * 路径均相对于仓库根目录且省略扩展名。
 */
export const ANDROID_TRIMMED_DESKTOP_MODULES = {
    'src/components/app/desktop/DesktopElectronHost': 'export default function DesktopElectronHost() { return null; }\n',
    'src/components/app/desktop/DesktopTitlebarShell': 'export default function DesktopTitlebarShell() { return null; }\n',
    'src/hooks/useNativeTrafficLights': 'export const useNativeTrafficLights = () => false;\n',
    'src/components/ponder/PonderHost': 'export default function PonderHost() { return null; }\n',
    'src/components/app/scratchpad/ScratchpadHost': 'export default function ScratchpadHost() { return null; }\n',
    'src/components/app/scratchpad/useScratchpadPlayback': EMPTY_SCRATCHPAD_PLAYBACK_STUB,
    'src/components/app/PlayerPanel': 'export default function PlayerPanel() { return null; }\n',
    'src/components/modal/LegacyModelsPrompt': 'export default function LegacyModelsPrompt() { return null; }\n',
    'src/components/modal/UserGuideModal': 'export const UserGuideModal = () => null;\nexport default UserGuideModal;\n',
    'src/components/modal/playback-entry-view/PlaybackEntryViewPrompt': 'export const PlaybackEntryViewPrompt = () => null;\nexport default PlaybackEntryViewPrompt;\n',
    'src/components/remote/RemoteControlApp': 'export default function RemoteControlApp() { return null; }\n',
    'src/components/obs/ObsBrowserSourceApp': 'export default function ObsBrowserSourceApp() { return null; }\n',
    'src/components/obs/ObsNowPlayingSourceApp': 'export default function ObsNowPlayingSourceApp() { return null; }\n',
    'src/components/obs/ObsPlayerCapSourceApp': 'export default function ObsPlayerCapSourceApp() { return null; }\n',
    'src/components/perfCheck/PerfCheckApp': 'export default function PerfCheckApp() { return null; }\n',
    'src/components/modal/settings/pages/DesktopPage': 'export const OPTIONS = [];\nexport default function DesktopPage() { return null; }\n',
    'src/components/modal/settings/pages/RemotePage': 'export const OPTIONS = [];\nexport default function RemotePage() { return null; }\n',
    'src/components/modal/settings/pages/ModsPage': 'export const OPTIONS = [];\nexport default function ModsPage() { return null; }\n',
    'src/components/modal/settings/pages/GlobalShortcutsGroup': 'export const GLOBAL_SHORTCUTS = { id: \'globalShortcuts\', titleKey: \'options.settingsHeadingGlobalShortcuts\', electronOnly: true };\nexport const GLOBAL_SHORTCUTS_OPTIONS = [];\nexport const GlobalShortcutsGroup = () => null;\nexport default GlobalShortcutsGroup;\n',
    'src/components/command-palette/globalShortcuts/useGlobalShortcuts': 'export const useGlobalShortcuts = () => {};\n',
    'src/components/command-palette/globalShortcuts/runGlobalShortcutCommand': 'export const runGlobalShortcutCommand = () => false;\n',
    'src/mods/market/ModsWindow': 'export default function ModsWindow() { return null; }\n',
    'src/mods/market/useModMarketStore': EMPTY_MOD_MARKET_STORE_STUB,
    'src/mods/runtime/mainWindowStart': 'export const SOURCE_FIRST_SCREEN_MS = 0;\nexport const noteFoliumFirstScreenMounted = () => {};\nexport const startFoliumForMainWindow = async () => {};\n',
    'src/mods/runtime/FoliumMainWindowHost': 'export const shouldMountFoliumMainWindowHost = () => false;\nexport default function FoliumMainWindowHost() { return null; }\n',
    'src/mods/runtime/queue/queueReplaceUndo': EMPTY_QUEUE_REPLACE_UNDO_STUB,
    'src/services/stemMixer/useStemMixer': 'export function useStemMixer() {}\n',
    'src/components/app/playback/useStagePlaybackController': EMPTY_STAGE_CONTROLLER_STUB,
    'src/components/app/stage/StageSessionEmptyState': 'export default function StageSessionEmptyState() { return null; }\n',
    'src/components/perfCheck/PerfCheckOffer': 'export const PERF_CHECK_OFFERED_KEY = \'folia_perf_check_offered\';\nexport default function PerfCheckOffer() { return null; }\n',
};

/**
 * 解析 Vite rollupOptions.input：Android 构建仅保留主页面 index.html，
 * 桌面端与 Web 构建保持 stage-client.html 与 mod-export.html 入口不变。
 * @param {boolean} isAndroidBuild
 * @returns {Record<string, string>}
 */
export function resolveViteBuildInputs(isAndroidBuild) {
    if (isAndroidBuild) {
        return {
            main: 'index.html',
        };
    }
    return {
        main: 'index.html',
        stageClient: 'stage-client.html',
        modExport: 'mod-export.html',
    };
}

/**
 * @param {string} filePath
 * @param {string} rootDir
 */
function normalizeRelativeModuleKey(filePath, rootDir) {
    const relative = path.relative(rootDir, filePath).split(path.sep).join('/');
    return relative.replace(/\.(?:[cm]?[jt]sx?)$/, '');
}

/**
 * @param {string} source
 * @param {string | undefined} importer
 * @param {string} rootDir
 */
function resolveImportToModuleKey(source, importer, rootDir) {
    if (!source || source.startsWith('\0') || source.startsWith('virtual:')) {
        return null;
    }
    const cleanSource = source.split('?')[0].split('#')[0];
    if (cleanSource.startsWith('@/')) {
        return normalizeRelativeModuleKey(path.resolve(rootDir, 'src', cleanSource.slice(2)), rootDir);
    }
    if (cleanSource.startsWith('.')) {
        if (!importer) return null;
        const cleanImporter = importer.split('?')[0].split('#')[0];
        return normalizeRelativeModuleKey(path.resolve(path.dirname(cleanImporter), cleanSource), rootDir);
    }
    if (path.isAbsolute(cleanSource)) {
        return normalizeRelativeModuleKey(cleanSource, rootDir);
    }
    return null;
}

/**
 * Android 构建期裁剪插件：将仅桌面端使用的懒加载宿主模块解析为虚拟空壳，
 * 避免 Rolldown 在 Android dist/assets/ 中生成无用的桌面端 chunk。
 * @param {boolean} enabled
 * @param {string} [rootDir]
 * @returns {import('vite').Plugin}
 */
export function androidTrimDesktopModulesPlugin(enabled, rootDir = process.cwd()) {
    return {
        name: 'folia-android-trim-desktop-modules',
        enforce: /** @type {const} */ ('pre'),
        resolveId(source, importer) {
            if (!enabled) return null;
            const key = resolveImportToModuleKey(source, importer, rootDir);
            if (!key || !(key in ANDROID_TRIMMED_DESKTOP_MODULES)) {
                return null;
            }
            return `${VIRTUAL_STUB_PREFIX}${key}`;
        },
        load(id) {
            if (!enabled || !id.startsWith(VIRTUAL_STUB_PREFIX)) {
                return null;
            }
            const key = id.slice(VIRTUAL_STUB_PREFIX.length);
            return /** @type {Record<string, string>} */ (ANDROID_TRIMMED_DESKTOP_MODULES)[key] ?? null;
        },
    };
}
