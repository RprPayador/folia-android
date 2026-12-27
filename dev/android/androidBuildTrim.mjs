import path from 'node:path';

// dev/android/androidBuildTrim.mjs
// Android Web 构建专属裁剪：移除仅限桌面端/Electron 的 HTML 入口，并在 Android 构建期将仅桌面端使用的懒加载宿主模块替换为轻量空壳。

const VIRTUAL_STUB_PREFIX = '\0folia-android-desktop-stub:';

/**
 * 仅在桌面端或非 Android 模式下挂载、在 Android WebView 构建中无需产出的模块清单。
 * 路径均相对于仓库根目录且省略扩展名。
 */
export const ANDROID_TRIMMED_DESKTOP_MODULES = {
    'src/components/app/desktop/DesktopElectronHost': 'export default function DesktopElectronHost() { return null; }\n',
    'src/components/ponder/PonderHost': 'export default function PonderHost() { return null; }\n',
    'src/components/app/scratchpad/ScratchpadHost': 'export default function ScratchpadHost() { return null; }\n',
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
    'src/mods/market/ModsWindow': 'export default function ModsWindow() { return null; }\n',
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
