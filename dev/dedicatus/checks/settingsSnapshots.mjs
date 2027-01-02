import fs from 'node:fs';
import path from 'node:path';
import { edgeKey } from '../../mcp/ts-code-map/graph/modules.mjs';

// dev/dedicatus/checks/settingsSnapshots.mjs
// D313：防止非全量编辑器文件在 src/ 中引入 select*SettingsSnapshot 等整域设置快照，导致高频设置变更触发大范围重渲染。

/** 允许使用整域设置快照的全量域编辑器白名单。 */
export const SETTINGS_SNAPSHOT_ALLOWED_CONSUMERS = [
    'src/components/visualizer/window/VisPlayground.tsx',
    'src/components/modal/settings/pages/GeneralPage.tsx',
];

const STORES_PREFIX = 'src/stores/';
const SNAPSHOT_SELECTOR_RE = /\b(select[A-Za-z0-9]*SettingsSnapshot|select(?:SleepTimer|SettingsModal|VisualizerAsset)Snapshot)\b/g;
const VALUE_IMPORT_FROM_STORE_RE = /^import\s+(?!type\b)([\s\S]*?)\s+from\s+['"][^'"]*stores\/[^'"]+['"]\s*;?/gm;

const extractImportedSnapshotSelectors = (source) => {
    const found = new Set();
    for (const match of source.matchAll(VALUE_IMPORT_FROM_STORE_RE)) {
        const clause = match[1];
        for (const symbolMatch of clause.matchAll(SNAPSHOT_SELECTOR_RE)) {
            found.add(symbolMatch[1]);
        }
    }
    return [...found].sort();
};

/**
 * 检查非白名单应用代码是否从 src/stores/ 引入整域设置快照选择器。
 * @param {string} rootDir
 * @param {{ forward: Map<string, Set<string>>, typeOnly: Set<string> }} graph
 * @param {Iterable<string>} allowed
 */
export function checkSettingsSnapshots(rootDir, graph, allowed = SETTINGS_SNAPSHOT_ALLOWED_CONSUMERS) {
    const allowedSet = new Set(allowed);
    const findings = [];
    for (const [file, targets] of graph.forward) {
        if (!file.startsWith('src/') || file.startsWith(STORES_PREFIX) || allowedSet.has(file)) continue;
        let importsStore = false;
        for (const target of targets) {
            if (target.startsWith(STORES_PREFIX) && !graph.typeOnly.has(edgeKey(file, target))) {
                importsStore = true;
                break;
            }
        }
        if (!importsStore) continue;
        const fullPath = path.join(rootDir, file);
        if (!fs.existsSync(fullPath)) continue;
        const source = fs.readFileSync(fullPath, 'utf8');
        for (const symbol of extractImportedSnapshotSelectors(source)) {
            findings.push({
                code: 'D313',
                file,
                message: `非全量编辑器不应引入整域设置快照 ${symbol}，请改为按需细粒度选择器（稳定 action 独立读取）；确需全量编辑请登记在 dev/dedicatus/checks/settingsSnapshots.mjs`,
                key: `D313:${file}:${symbol}`,
            });
        }
    }
    findings.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return findings;
}
