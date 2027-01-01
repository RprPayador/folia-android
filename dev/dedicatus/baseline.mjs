import fs from 'node:fs';
import path from 'node:path';
import { codeInfo } from './codes.mjs';
// dev/dedicatus/baseline.mjs
// 基线：已知的旧违规，以“代码:位置”为 key。检查结果减去基线就是新违规；基线里有、但已经不再违规的条目必须删掉（D002）。
// 程序只删不加（--prune）；往基线里加条目只能手改文件，CI 拿它和目标分支的基线比，多出来的报 D001。
// ESLint 的抑制文件（eslint-suppressions.json）是另一份基线，同样只减不增，见 compareSuppressions。

export const BASELINE_FILE = 'dev/dedicatus/baseline.json';
export const ESLINT_SUPPRESSIONS_FILE = 'eslint-suppressions.json';

/** 实行高风险 ESLint 规则零抑制的生产目录前缀。 */
export const PROD_PATH_PREFIXES = [
    'src/',
    'shared/',
    'sources/',
    'api-ts/',
    'worker/',
    'sync-server/src/',
    'packages/folium-source-kit/',
];

/** 生产目录（src/、shared/、sources/、api-ts/、worker/、sync-server/src/、packages/folium-source-kit/）禁止写入 eslint-suppressions.json 的 8 类高风险规则。 */
export const PROD_ZERO_SUPPRESSION_RULES = new Set([
    'react-hooks/rules-of-hooks',
    'dedicatus/stale-after-await',
    'dedicatus/effect-cleanup',
    'dedicatus/error-text-in-ui',
    'dedicatus/hot-callback-state',
    '@typescript-eslint/no-floating-promises',
    '@typescript-eslint/no-misused-promises',
    '@typescript-eslint/await-thenable',
]);

/** 实行高风险异步与 Hooks 规则零抑制的测试目录前缀。 */
export const TEST_PATH_PREFIXES = ['test/', 'sync-server/test/'];

/** 测试目录（test/、sync-server/test/）禁止写入 eslint-suppressions.json 的 4 类高风险规则（与 eslint.config.mjs 的 TEST_KEEP 对齐）。 */
export const TEST_ZERO_SUPPRESSION_RULES = new Set([
    '@typescript-eslint/no-floating-promises',
    '@typescript-eslint/no-misused-promises',
    '@typescript-eslint/await-thenable',
    'react-hooks/rules-of-hooks',
]);

/** 生产目录纳入只降不升配额上限与禁止拆文件搬家豁免的 6 条不安全类型规则。 */
export const PROD_UNSAFE_TYPE_RULES = new Set([
    '@typescript-eslint/no-explicit-any',
    '@typescript-eslint/no-unsafe-assignment',
    '@typescript-eslint/no-unsafe-member-access',
    '@typescript-eslint/no-unsafe-call',
    '@typescript-eslint/no-unsafe-return',
    '@typescript-eslint/no-unsafe-argument',
]);

/** 生产目录纳入只降不升配额上限与禁止拆文件搬家豁免的 Hooks 依赖规则。 */
export const PROD_HOOK_DEPS_RULE = 'react-hooks/exhaustive-deps';

/** 生产目录禁止通过拆分文件搬家（--adopt-moved）转移抑制计数的规则集合。 */
export const PROD_NO_TRANSFER_RULES = new Set([
    ...PROD_UNSAFE_TYPE_RULES,
    PROD_HOOK_DEPS_RULE,
]);

/**
 * 生产目录不安全类型与 Hooks 依赖抑制的只降不升配额上限（按总计、规则、目录维度）。
 * 计数超限时阻断（D001）；计数低于上限时提示下调配额（D002 notice）。
 */
export const PROD_SUPPRESSION_QUOTAS = {
    unsafeTypes: {
        total: 454,
        byRule: {
            '@typescript-eslint/no-explicit-any': 89,
            '@typescript-eslint/no-unsafe-argument': 47,
            '@typescript-eslint/no-unsafe-assignment': 100,
            '@typescript-eslint/no-unsafe-call': 34,
            '@typescript-eslint/no-unsafe-member-access': 168,
            '@typescript-eslint/no-unsafe-return': 16,
        },
        byDir: {
            'src/': 391,
            'shared/': 0,
            'sources/': 6,
            'api-ts/': 44,
            'worker/': 13,
            'sync-server/src/': 0,
            'packages/folium-source-kit/': 0,
        },
    },
    exhaustiveDeps: {
        total: 119,
        byDir: {
            'src/': 119,
            'shared/': 0,
            'sources/': 0,
            'api-ts/': 0,
            'worker/': 0,
            'sync-server/src/': 0,
            'packages/folium-source-kit/': 0,
        },
    },
};

/** 测试目录 Playwright 固定延时（D447）对应的 ESLint 规则名。 */
export const TEST_D447_RULE = 'dedicatus/restricted-apis';

/** 按最具体前缀优先匹配的 Playwright 测试目录划分（test/ui/android/ 必须位于 test/ui/ 之前）。 */
export const TEST_D447_DIR_PREFIXES = ['test/ui/android/', 'test/ui/', 'test/component/'];

/**
 * 测试目录 D447（waitForTimeout）抑制的只降不升配额上限（按总计与子目录维度）。
 * 计数超限时阻断（D001）；计数低于上限时提示下调配额（D002 notice）。
 */
export const TEST_D447_QUOTAS = {
    total: 74,
    byDir: {
        'test/ui/android/': 0,
        'test/ui/': 23,
        'test/component/': 51,
    },
};

/** 返回仓库相对路径所属的 Playwright D447 配额目录前缀；不属于配额目录时返回 null。 */
export function testD447DirOf(file) {
    if (typeof file !== 'string') return null;
    const normalized = file.replaceAll('\\', '/');
    return TEST_D447_DIR_PREFIXES.find(prefix => normalized.startsWith(prefix)) ?? null;
}

/** 返回仓库相对路径所属的生产目录前缀；不属于生产目录时返回 null。 */
export function productionDirOf(file) {
    if (typeof file !== 'string') return null;
    const normalized = file.replaceAll('\\', '/');
    return PROD_PATH_PREFIXES.find(prefix => normalized.startsWith(prefix)) ?? null;
}

/** 判断仓库相对路径是否属于生产目录（src/、shared/、sources/、api-ts/、worker/、sync-server/src/、packages/folium-source-kit/）。 */
export function isProductionPath(file) {
    return productionDirOf(file) !== null;
}

/** 判断仓库相对路径是否属于测试目录（test/、sync-server/test/）。 */
export function isTestPath(file) {
    if (typeof file !== 'string') return false;
    const normalized = file.replaceAll('\\', '/');
    return TEST_PATH_PREFIXES.some(prefix => normalized.startsWith(prefix));
}

/**
 * 扫描当前 eslint-suppressions.json 中违反“生产目录高风险规则零抑制”门禁的条目（D001）。
 * 不论是否有比较基点、也不论是否经过文件拆分搬家，只要生产路径中存在这 8 类规则的任意抑制即上报。
 * @param {object} suppressions
 * @returns {{ file: string, rule: string, count: number }[]}
 */
export function forbiddenProductionSuppressions(suppressions) {
    const violations = [];
    for (const [file, rules] of Object.entries(suppressions ?? {})) {
        if (!isProductionPath(file)) continue;
        for (const [rule, entry] of Object.entries(rules ?? {})) {
            if (!PROD_ZERO_SUPPRESSION_RULES.has(rule)) continue;
            const count = Number(entry?.count ?? 0);
            if (count > 0) violations.push({ file, rule, count });
        }
    }
    return violations.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.rule < b.rule ? -1 : 1));
}

/**
 * 扫描当前 eslint-suppressions.json 中违反“测试目录高风险规则零抑制”门禁的条目（D001）。
 * @param {object} suppressions
 * @returns {{ file: string, rule: string, count: number }[]}
 */
export function forbiddenTestSuppressions(suppressions) {
    const violations = [];
    for (const [file, rules] of Object.entries(suppressions ?? {})) {
        if (!isTestPath(file)) continue;
        for (const [rule, entry] of Object.entries(rules ?? {})) {
            if (!TEST_ZERO_SUPPRESSION_RULES.has(rule)) continue;
            const count = Number(entry?.count ?? 0);
            if (count > 0) violations.push({ file, rule, count });
        }
    }
    return violations.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.rule < b.rule ? -1 : 1));
}

/**
 * 检查生产目录不安全类型（6 条规则）与 react-hooks/exhaustive-deps 的抑制总数、分规则数与分目录数是否超过配额上限，
 * 以及是否存在可下调配额的余量。
 * @param {object} suppressions
 * @param {typeof PROD_SUPPRESSION_QUOTAS} [quotas]
 * @returns {{
 *   exceeded: { category: 'unsafeTypes' | 'exhaustiveDeps', scope: 'total' | 'rule' | 'dir', name: string, actual: number, limit: number }[],
 *   underQuota: { category: 'unsafeTypes' | 'exhaustiveDeps', scope: 'total' | 'rule' | 'dir', name: string, actual: number, limit: number }[],
 *   counts: {
 *     unsafeTypes: { total: number, byRule: Record<string, number>, byDir: Record<string, number> },
 *     exhaustiveDeps: { total: number, byDir: Record<string, number> },
 *   },
 * }}
 */
export function checkProductionSuppressionQuotas(suppressions, quotas = PROD_SUPPRESSION_QUOTAS) {
    const unsafeByRule = Object.fromEntries([...PROD_UNSAFE_TYPE_RULES].map(rule => [rule, 0]));
    const unsafeByDir = Object.fromEntries(PROD_PATH_PREFIXES.map(dir => [dir, 0]));
    const depsByDir = Object.fromEntries(PROD_PATH_PREFIXES.map(dir => [dir, 0]));
    let unsafeTotal = 0;
    let depsTotal = 0;

    for (const [file, rules] of Object.entries(suppressions ?? {})) {
        const dir = productionDirOf(file);
        if (!dir) continue;
        for (const [rule, entry] of Object.entries(rules ?? {})) {
            const count = Number(entry?.count ?? 0);
            if (count <= 0) continue;
            if (PROD_UNSAFE_TYPE_RULES.has(rule)) {
                unsafeTotal += count;
                unsafeByRule[rule] = (unsafeByRule[rule] ?? 0) + count;
                unsafeByDir[dir] = (unsafeByDir[dir] ?? 0) + count;
            } else if (rule === PROD_HOOK_DEPS_RULE) {
                depsTotal += count;
                depsByDir[dir] = (depsByDir[dir] ?? 0) + count;
            }
        }
    }

    const exceeded = [];
    const underQuota = [];
    const record = (category, scope, name, actual, limit) => {
        if (actual > limit) exceeded.push({ category, scope, name, actual, limit });
        else if (actual < limit) underQuota.push({ category, scope, name, actual, limit });
    };

    record('unsafeTypes', 'total', 'total', unsafeTotal, quotas.unsafeTypes.total);
    for (const rule of [...PROD_UNSAFE_TYPE_RULES].sort()) {
        record('unsafeTypes', 'rule', rule, unsafeByRule[rule] ?? 0, quotas.unsafeTypes.byRule[rule] ?? 0);
    }
    for (const dir of PROD_PATH_PREFIXES) {
        record('unsafeTypes', 'dir', dir, unsafeByDir[dir] ?? 0, quotas.unsafeTypes.byDir[dir] ?? 0);
    }

    record('exhaustiveDeps', 'total', 'total', depsTotal, quotas.exhaustiveDeps.total);
    for (const dir of PROD_PATH_PREFIXES) {
        record('exhaustiveDeps', 'dir', dir, depsByDir[dir] ?? 0, quotas.exhaustiveDeps.byDir[dir] ?? 0);
    }

    return {
        exceeded,
        underQuota,
        counts: {
            unsafeTypes: { total: unsafeTotal, byRule: unsafeByRule, byDir: unsafeByDir },
            exhaustiveDeps: { total: depsTotal, byDir: depsByDir },
        },
    };
}

/**
 * 检查测试目录 D447（dedicatus/restricted-apis）的抑制总数与分目录数是否超过配额上限，
 * 以及是否存在可下调配额的余量。
 * @param {object} suppressions
 * @param {typeof TEST_D447_QUOTAS} [quotas]
 * @returns {{
 *   exceeded: { scope: 'total' | 'dir', name: string, actual: number, limit: number }[],
 *   underQuota: { scope: 'total' | 'dir', name: string, actual: number, limit: number }[],
 *   counts: { total: number, byDir: Record<string, number> },
 * }}
 */
export function checkTestD447Quotas(suppressions, quotas = TEST_D447_QUOTAS) {
    const byDir = Object.fromEntries(TEST_D447_DIR_PREFIXES.map(dir => [dir, 0]));
    let total = 0;

    for (const [file, rules] of Object.entries(suppressions ?? {})) {
        const dir = testD447DirOf(file);
        if (!dir) continue;
        const count = Number(rules?.[TEST_D447_RULE]?.count ?? 0);
        if (count <= 0) continue;
        total += count;
        byDir[dir] = (byDir[dir] ?? 0) + count;
    }

    const exceeded = [];
    const underQuota = [];
    const record = (scope, name, actual, limit) => {
        if (actual > limit) exceeded.push({ scope, name, actual, limit });
        else if (actual < limit) underQuota.push({ scope, name, actual, limit });
    };

    record('total', 'total', total, quotas.total);
    for (const dir of TEST_D447_DIR_PREFIXES) {
        record('dir', dir, byDir[dir] ?? 0, quotas.byDir[dir] ?? 0);
    }

    return {
        exceeded,
        underQuota,
        counts: { total, byDir },
    };
}

const NOTE = '已知的旧违规，只减不增：修好一条就跑 `npm run dedicatus -- --prune` 删掉；不要手动往里加（CI 会报 D001）。';

/** 从 codes.mjs 源码中提取已登记的 Dxxx 代码集合；源码不存在时返回 null。 */
export function extractRegisteredCodes(codesSourceText) {
    if (typeof codesSourceText !== 'string') return null;
    return new Set([...codesSourceText.matchAll(/^\s+(D\d{3})\s*:/gm)].map(match => match[1]));
}

/**
 * 解析基线文件的内容；格式不对抛错（由调用方报 D004）。
 * @param {string} text
 * @returns {string[]}
 */
export function parseBaseline(text) {
    const data = JSON.parse(text);
    if (!data || !Array.isArray(data.entries) || data.entries.some(entry => typeof entry !== 'string')) {
        throw new Error(`${BASELINE_FILE} 格式不对：需要 { "entries": string[] }`);
    }
    return data.entries;
}

export function loadBaseline(root) {
    const file = path.join(root, BASELINE_FILE);
    if (!fs.existsSync(file)) return [];
    return parseBaseline(fs.readFileSync(file, 'utf8'));
}

export function serializeBaseline(entries) {
    const sorted = [...new Set(entries)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `${JSON.stringify({ note: NOTE, entries: sorted }, null, 4)}\n`;
}

export function saveBaseline(root, entries) {
    fs.writeFileSync(path.join(root, BASELINE_FILE), serializeBaseline(entries));
}

/**
 * Dedicatus 的一条检查结果。key 用来和基线对账：边是 `代码:from->to`，文件是 `代码:文件`。
 * @typedef {{ code: string, file: string, message: string, key: string, to?: string, line?: number, column?: number, rule?: string }} Finding
 */

/**
 * 检查结果和基线对账。
 * @param {Finding[]} findings
 * @param {string[]} entries
 * @returns {{ fresh: Finding[], known: Finding[], stale: string[], unknown: string[] }}
 *   fresh：基线里没有的（新违规）；known：基线里有的；stale：基线里有但已经不再违规的 key；unknown：基线里代码不存在或已废弃的 key。
 */
export function compareWithBaseline(findings, entries) {
    const baseline = new Set(entries);
    const present = new Set(findings.map(finding => finding.key));
    return {
        fresh: findings.filter(finding => !baseline.has(finding.key)),
        known: findings.filter(finding => baseline.has(finding.key)),
        stale: entries.filter(key => !present.has(key) && codeInfo(key.split(':')[0])),
        unknown: entries.filter(key => !codeInfo(key.split(':')[0])),
    };
}

/**
 * 按改名把基线 key 里的路径换成新路径。key 是 `代码:路径` 或 `代码:from->to`。
 * @param {string} key
 * @param {Map<string, string>} renameMap 旧路径 → 新路径
 */
export function renameKey(key, renameMap) {
    const colon = key.indexOf(':');
    if (colon < 0 || renameMap.size === 0) return key;
    const rest = key.slice(colon + 1).split('->').map(part => renameMap.get(part) ?? part).join('->');
    return `${key.slice(0, colon)}:${rest}`;
}

/** 挪了文件以后的基线：只换路径，不增不减。 */
export const migrateBaseline = (entries, renameMap) => entries.map(key => renameKey(key, renameMap));

/** 挪了文件以后的 ESLint 抑制：条目跟着文件走（新旧两边都有时计数相加）。 */
export function migrateSuppressions(suppressions, renameMap) {
    const out = {};
    for (const [file, rules] of Object.entries(suppressions ?? {})) {
        const target = renameMap.get(file) ?? file;
        out[target] ??= {};
        for (const [rule, entry] of Object.entries(rules ?? {})) {
            const count = Number(entry?.count ?? 0) + Number(out[target][rule]?.count ?? 0);
            out[target][rule] = { count };
        }
    }
    return Object.fromEntries(Object.keys(out).sort().map(file => [file, Object.fromEntries(Object.keys(out[file]).sort().map(rule => [rule, out[file][rule]]))]));
}

/**
 * 目标分支上没有、现在多出来的基线条目（D001）。目标分支还没有基线文件时（第一次引入）不报。
 * 目标分支的条目先按这次的改名换成新路径：挪文件时把条目跟着挪过去不算增长。
 */
export function baselineGrowth(currentEntries, baseEntries, renameMap = new Map()) {
    if (baseEntries === null) return [];
    const before = new Set(migrateBaseline(baseEntries, renameMap));
    return currentEntries.filter(key => !before.has(key));
}

/**
 * ESLint 抑制文件的增长（D001）：任何“文件 × 规则”的计数比目标分支大（目标分支的条目先按改名换到新路径）。
 * 抑制文件的格式是 `{ "<文件>": { "<规则>": { "count": n } } }`。目标分支还没有这个文件时不报。
 * @returns {{ file: string, rule: string, before: number, after: number }[]}
 */
export function suppressionGrowth(current, base, renameMap = new Map()) {
    if (base === null) return [];
    const migrated = migrateSuppressions(base, renameMap);
    const growth = [];
    for (const [file, rules] of Object.entries(current ?? {})) {
        for (const [rule, entry] of Object.entries(rules ?? {})) {
            const after = Number(entry?.count ?? 0);
            const before = Number(migrated[file]?.[rule]?.count ?? 0);
            if (after > before) growth.push({ file, rule, before, after });
        }
    }
    return growth.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.rule < b.rule ? -1 : 1));
}

/** 基线 key 落在哪个文件上（`代码:from->to` 取 from）。 */
const keyFile = key => key.slice(key.indexOf(':') + 1).split('->')[0];

/**
 * 拆文件时旧账跟着代码搬家：新建文件里登记的基线条目，只要同一个代码在别处减少了同样多，就不算增长。
 * @param {string[]} currentEntries
 * @param {string[] | null} baseEntries
 * @param {Map<string, string>} renameMap
 * @param {Set<string>} newFiles 这次新建的文件
 * @returns {{ growth: string[], transferred: string[] }}
 */
export function baselineGrowthWithTransfers(currentEntries, baseEntries, renameMap, newFiles) {
    const growth = baselineGrowth(currentEntries, baseEntries, renameMap);
    if (baseEntries === null || growth.length === 0) return { growth, transferred: [] };
    const current = new Set(currentEntries);
    const removedByCode = new Map();
    for (const key of migrateBaseline(baseEntries, renameMap)) {
        if (current.has(key)) continue;
        const code = key.split(':')[0];
        removedByCode.set(code, (removedByCode.get(code) ?? 0) + 1);
    }
    const remaining = [];
    const transferred = [];
    for (const key of growth) {
        const code = key.split(':')[0];
        const budget = removedByCode.get(code) ?? 0;
        if (newFiles.has(keyFile(key)) && budget > 0) {
            removedByCode.set(code, budget - 1);
            transferred.push(key);
        } else {
            remaining.push(key);
        }
    }
    return { growth: remaining, transferred };
}

/**
 * ESLint 抑制的同一种搬家：新建文件里登记的计数，不超过“这个文件里落在挪过来的行上的该规则违规数”，
 * 并且同一条规则在别处减少的总数够抵，就不算增长。
 * @param {object} current 当前的抑制文件
 * @param {object | null} base 目标分支的抑制文件
 * @param {Map<string, string>} renameMap
 * @param {Set<string>} newFiles 这次新建的文件
 * @param {Map<string, number>} movedCounts `文件\u0000规则` → 落在挪过来的行上的违规数
 * @returns {{ growth: { file: string, rule: string, before: number, after: number }[], transferred: { file: string, rule: string, count: number }[] }}
 */
export function suppressionGrowthWithTransfers(current, base, renameMap, newFiles, movedCounts) {
    const growth = suppressionGrowth(current, base, renameMap);
    if (base === null || growth.length === 0) return { growth, transferred: [] };
    const migrated = migrateSuppressions(base, renameMap);
    const decreaseByRule = new Map();
    for (const [file, rules] of Object.entries(migrated)) {
        for (const [rule, entry] of Object.entries(rules)) {
            const drop = Number(entry.count ?? 0) - Number(current?.[file]?.[rule]?.count ?? 0);
            if (drop > 0) decreaseByRule.set(rule, (decreaseByRule.get(rule) ?? 0) + drop);
        }
    }
    const remaining = [];
    const transferred = [];
    for (const entry of growth) {
        const extra = entry.after - entry.before;
        const forbidProdTransfer = isProductionPath(entry.file) && PROD_NO_TRANSFER_RULES.has(entry.rule);
        const forbidTestD447Transfer = isTestPath(entry.file) && entry.rule === TEST_D447_RULE;
        const canTransfer = newFiles.has(entry.file) && !forbidProdTransfer && !forbidTestD447Transfer;
        const movable = canTransfer ? Math.min(extra, movedCounts.get(`${entry.file}\u0000${entry.rule}`) ?? 0, decreaseByRule.get(entry.rule) ?? 0) : 0;
        if (movable > 0) {
            decreaseByRule.set(entry.rule, (decreaseByRule.get(entry.rule) ?? 0) - movable);
            transferred.push({ file: entry.file, rule: entry.rule, count: movable });
        }
        if (extra > movable) remaining.push({ ...entry, before: entry.before + movable });
    }
    return { growth: remaining, transferred };
}
