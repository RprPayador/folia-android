import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// dev/electron/checkTypecheckRatchet.mjs
// Enforces a one-way ratchet on Electron main-process .cjs typecheck coverage, blocking new
// exclusions, wildcard or @ts-nocheck bypasses, and new non-style ESLint suppressions under electron/.

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const DEFAULT_EXCLUDE_PATH = 'tsconfig.electron.exclude.json';
export const DEFAULT_TSCONFIG_PATH = 'tsconfig.electron.json';
export const DEFAULT_ESLINT_CONFIG_PATH = 'eslint.config.mjs';
export const DEFAULT_SUPPRESSIONS_PATH = 'eslint-suppressions.json';
export const MAX_ELECTRON_TYPECHECK_EXCLUDED = 110;

const GLOB_META_PATTERN = /[*?[\]{}!]/;
const TS_NOCHECK_PATTERN = /^\s*(?:\/\/|\/\*+)\s*@ts-nocheck\b/m;

/**
 * Parses `tsconfig.electron.exclude.json` and returns its `exclude` entry list.
 * @param {string} jsonText
 * @returns {string[]}
 */
export function parseExcludeListJson(jsonText) {
    if (typeof jsonText !== 'string' || jsonText.trim().length === 0) {
        throw new Error('Electron typecheck exclude file is empty.');
    }
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.exclude)) {
        throw new Error('Electron typecheck exclude file must contain a top-level "exclude" string array.');
    }
    for (const entry of parsed.exclude) {
        if (typeof entry !== 'string') {
            throw new Error(`Invalid non-string entry in exclude list: ${String(entry)}`);
        }
    }
    return parsed.exclude;
}

/**
 * Validates that every exclusion entry is a normalized, exact, unique, sorted, existing electron/*.cjs file path.
 * @param {readonly string[]} excludeList
 * @param {ReadonlySet<string> | null} [existingElectronFiles]
 * @returns {string[]}
 */
export function validateExcludeEntries(excludeList, existingElectronFiles = null) {
    const violations = [];
    const seen = new Set();

    for (let i = 0; i < excludeList.length; i += 1) {
        const entry = excludeList[i];
        if (!entry || entry.trim() !== entry) {
            violations.push(`Exclude entry contains empty or padded whitespace: ${JSON.stringify(entry)}`);
            continue;
        }
        if (GLOB_META_PATTERN.test(entry)) {
            violations.push(
                `Exclude entry "${entry}" uses wildcard/glob syntax; only explicit electron/**/*.cjs file paths are permitted.`,
            );
            continue;
        }
        if (entry.includes('\\') || entry.startsWith('./') || entry.includes('..') || !entry.startsWith('electron/') || !entry.endsWith('.cjs')) {
            violations.push(`Exclude entry "${entry}" must be a normalized repo-relative electron/**/*.cjs path.`);
            continue;
        }
        if (seen.has(entry)) {
            violations.push(`Duplicate exclude entry: "${entry}".`);
            continue;
        }
        seen.add(entry);
        if (i > 0 && excludeList[i - 1] > entry) {
            violations.push(`Exclude list is not sorted lexicographically near "${entry}" (after "${excludeList[i - 1]}").`);
        }
        if (existingElectronFiles && !existingElectronFiles.has(entry)) {
            violations.push(`Stale exclude entry "${entry}" does not match any existing file on disk.`);
        }
    }

    return violations;
}

/**
 * Validates that `tsconfig.electron.json` and `eslint.config.mjs` share the single exclusion source of truth.
 * @param {{ tsconfigText: string, eslintConfigText: string }} params
 * @returns {string[]}
 */
export function validateConfigAlignment({ tsconfigText, eslintConfigText }) {
    const violations = [];
    const tsconfig = JSON.parse(tsconfigText);

    const extendsTarget = typeof tsconfig.extends === 'string' ? tsconfig.extends.replace(/^\.\//, '') : '';
    if (extendsTarget !== DEFAULT_EXCLUDE_PATH) {
        violations.push(`tsconfig.electron.json must set "extends": "./${DEFAULT_EXCLUDE_PATH}".`);
    }
    if (Array.isArray(tsconfig.exclude)) {
        violations.push('tsconfig.electron.json must not define its own "exclude" array; share tsconfig.electron.exclude.json instead.');
    }
    const include = Array.isArray(tsconfig.include) ? tsconfig.include : [];
    if (!include.includes('electron/**/*.cjs')) {
        violations.push('tsconfig.electron.json "include" must contain "electron/**/*.cjs".');
    }
    if (!include.includes('electron/**/*.d.cts')) {
        violations.push('tsconfig.electron.json "include" must contain "electron/**/*.d.cts".');
    }
    const compilerOptions = tsconfig.compilerOptions ?? {};
    for (const flag of ['allowJs', 'checkJs', 'strict', 'noEmit']) {
        if (compilerOptions[flag] !== true) {
            violations.push(`tsconfig.electron.json compilerOptions.${flag} must be true.`);
        }
    }

    if (!eslintConfigText.includes(DEFAULT_EXCLUDE_PATH)) {
        violations.push(`eslint.config.mjs must read ${DEFAULT_EXCLUDE_PATH} directly.`);
    }
    if (/\bELECTRON_TYPED\b/.test(eslintConfigText)) {
        violations.push('eslint.config.mjs must not keep the hardcoded ELECTRON_TYPED whitelist.');
    }
    if (!eslintConfigText.includes("'electron/**/*.cjs'") && !eslintConfigText.includes('"electron/**/*.cjs"')) {
        violations.push('eslint.config.mjs must target electron/**/*.cjs for strictTypeChecked.');
    }

    return violations;
}

/**
 * Scans managed Electron .cjs source files for `@ts-nocheck` bypass directives.
 * @param {readonly { file: string, content: string }[]} managedFiles
 * @returns {{ file: string, line: number }[]}
 */
export function findTsNocheckDirectives(managedFiles) {
    const hits = [];
    for (const { file, content } of managedFiles) {
        const match = TS_NOCHECK_PATTERN.exec(content);
        if (match) {
            const line = content.slice(0, match.index).split('\n').length;
            hits.push({ file, line });
        }
    }
    return hits;
}

/**
 * Extracts non-style (`!rule.startsWith('@stylistic/')`) ESLint suppression counts under `electron/`.
 * @param {string} jsonText
 * @returns {{ total: number, byFile: Record<string, Record<string, number>> }}
 */
export function parseElectronNonStyleSuppressions(jsonText) {
    const parsed = JSON.parse(jsonText);
    const byFile = Object.create(null);
    let total = 0;

    for (const [file, rules] of Object.entries(parsed)) {
        if (!file.startsWith('electron/') || !rules || typeof rules !== 'object') {
            continue;
        }
        const nonStyle = Object.create(null);
        for (const [ruleId, entry] of Object.entries(rules)) {
            if (ruleId.startsWith('@stylistic/')) {
                continue;
            }
            const count = typeof entry?.count === 'number' ? entry.count : 0;
            if (count > 0) {
                nonStyle[ruleId] = count;
                total += count;
            }
        }
        if (Object.keys(nonStyle).length > 0) {
            byFile[file] = nonStyle;
        }
    }

    return { total, byFile };
}

/**
 * Parses `git diff --name-status -M` output into a map of `oldPath -> newPath` for renames.
 * @param {string} nameStatusOutput
 * @returns {Map<string, string>}
 */
export function parseGitRenames(nameStatusOutput) {
    const renameMap = new Map();
    if (!nameStatusOutput) {
        return renameMap;
    }
    for (const line of nameStatusOutput.split(/\r?\n/)) {
        if (!line.startsWith('R')) {
            continue;
        }
        const parts = line.split('\t');
        if (parts.length >= 3 && parts[1] && parts[2]) {
            renameMap.set(parts[1], parts[2]);
        }
    }
    return renameMap;
}

/**
 * Evaluates all Electron typecheck ratchet invariants and returns a structured verdict and coverage report.
 * @param {{
 *   allElectronFiles: readonly string[],
 *   currentExclude: readonly string[],
 *   maxExcluded?: number,
 *   baseExclude?: readonly string[] | null,
 *   baseRef?: string | null,
 *   renameMap?: ReadonlyMap<string, string>,
 *   tsNocheckHits?: readonly { file: string, line: number }[],
 *   configViolations?: readonly string[],
 *   currentSuppressions?: { total: number, byFile: Record<string, Record<string, number>> } | null,
 *   baseSuppressions?: { total: number, byFile: Record<string, Record<string, number>> } | null,
 * }} params
 */
export function evaluateElectronTypecheckRatchet({
    allElectronFiles,
    currentExclude,
    maxExcluded = MAX_ELECTRON_TYPECHECK_EXCLUDED,
    baseExclude = null,
    baseRef = null,
    renameMap = new Map(),
    tsNocheckHits = [],
    configViolations = [],
    currentSuppressions = null,
    baseSuppressions = null,
}) {
    const violations = [...configViolations];
    const existingSet = new Set(allElectronFiles);
    violations.push(...validateExcludeEntries(currentExclude, existingSet));

    for (const hit of tsNocheckHits) {
        violations.push(`Managed file "${hit.file}:${hit.line}" contains @ts-nocheck; bypassing strict Electron typecheck is forbidden.`);
    }

    const excludedSet = new Set(currentExclude.filter(file => existingSet.has(file)));
    const total = allElectronFiles.length;
    const excluded = excludedSet.size;
    const managed = total - excluded;
    const coveragePercent = total > 0 ? Number(((managed / total) * 100).toFixed(1)) : 100;

    if (currentExclude.length > maxExcluded) {
        violations.push(
            `Electron exclude list has ${currentExclude.length} entries, exceeding ratchet ceiling ${maxExcluded} (+${currentExclude.length - maxExcluded}).`,
        );
    }

    const addedEntries = [];
    if (baseExclude) {
        const migratedBase = new Set(baseExclude.map(file => renameMap.get(file) ?? file));
        for (const entry of currentExclude) {
            if (!migratedBase.has(entry)) {
                addedEntries.push(entry);
            }
        }
        if (addedEntries.length > 0) {
            violations.push(
                `Added ${addedEntries.length} new Electron exclude entr${addedEntries.length === 1 ? 'y' : 'ies'} relative to ${baseRef || 'base'}: ${addedEntries.join(', ')}.`,
            );
        }
        if (currentExclude.length > baseExclude.length) {
            violations.push(
                `Electron exclude list grew by +${currentExclude.length - baseExclude.length} relative to ${baseRef || 'base'} (${baseExclude.length} -> ${currentExclude.length}).`,
            );
        }
    }

    const increasedSuppressions = [];
    if (currentSuppressions && baseSuppressions) {
        const migratedBaseSuppressions = Object.create(null);
        for (const [file, rules] of Object.entries(baseSuppressions.byFile)) {
            const targetFile = renameMap.get(file) ?? file;
            migratedBaseSuppressions[targetFile] = rules;
        }
        for (const [file, rules] of Object.entries(currentSuppressions.byFile)) {
            const baseRules = migratedBaseSuppressions[file] ?? {};
            for (const [ruleId, count] of Object.entries(rules)) {
                const prev = baseRules[ruleId] ?? 0;
                if (count > prev) {
                    increasedSuppressions.push({ file, ruleId, previous: prev, current: count, delta: count - prev });
                    violations.push(
                        `Non-style ESLint suppression grew in ${file} for ${ruleId}: ${prev} -> ${count} (+${count - prev}).`,
                    );
                }
            }
        }
    }

    return {
        ok: violations.length === 0,
        violations,
        stats: { total, managed, excluded, coveragePercent },
        addedEntries,
        increasedSuppressions,
        canTightenCeiling: currentExclude.length < maxExcluded,
        baseExcludedCount: baseExclude ? baseExclude.length : null,
        baseRef,
        maxExcluded,
    };
}

function listElectronCjsFiles(repoRoot) {
    const electronRoot = path.join(repoRoot, 'electron');
    const results = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.isFile() && entry.name.endsWith('.cjs')) {
                results.push(path.relative(repoRoot, full).split(path.sep).join('/'));
            }
        }
    };
    if (fs.existsSync(electronRoot)) {
        walk(electronRoot);
    }
    return results.sort();
}

function readGitFile(repoRoot, gitRef, repoRelativePath) {
    const normalizedPath = repoRelativePath.split(path.sep).join('/');
    try {
        return execFileSync('git', ['show', `${gitRef}:${normalizedPath}`], {
            cwd: repoRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
    } catch {
        return null;
    }
}

function listGitElectronCjsFiles(repoRoot, gitRef) {
    try {
        const output = execFileSync('git', ['ls-tree', '-r', '--name-only', gitRef, '--', 'electron'], {
            cwd: repoRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        return output
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(line => line.endsWith('.cjs'))
            .sort();
    } catch {
        return null;
    }
}

function readGitRenames(repoRoot, gitRef) {
    try {
        const output = execFileSync('git', ['diff', '--name-status', '-M', gitRef], {
            cwd: repoRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        return parseGitRenames(output);
    } catch {
        return new Map();
    }
}

function loadBaseExcludeList(repoRoot, gitRef, excludeRelPath) {
    const baseExcludeJson = readGitFile(repoRoot, gitRef, excludeRelPath);
    if (baseExcludeJson !== null) {
        return parseExcludeListJson(baseExcludeJson);
    }
    // Bootstrap fallback: before tsconfig.electron.exclude.json existed on baseRef, derive the
    // excluded set from baseRef's tsconfig.electron.json whitelist against electron/**/*.cjs.
    const baseTsconfigText = readGitFile(repoRoot, gitRef, DEFAULT_TSCONFIG_PATH);
    const baseElectronFiles = listGitElectronCjsFiles(repoRoot, gitRef);
    if (baseTsconfigText === null || baseElectronFiles === null) {
        return null;
    }
    const baseTsconfig = JSON.parse(baseTsconfigText);
    const baseIncluded = new Set(Array.isArray(baseTsconfig.include) ? baseTsconfig.include : []);
    return baseElectronFiles.filter(file => !baseIncluded.has(file));
}

function parseCliArgs(argv) {
    const options = {
        file: DEFAULT_EXCLUDE_PATH,
        max: MAX_ELECTRON_TYPECHECK_EXCLUDED,
        baseRef: null,
        noBase: false,
        requireBase: false,
    };

    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--file' && argv[i + 1]) {
            options.file = argv[++i];
        } else if (arg === '--max' && argv[i + 1]) {
            const parsed = Number.parseInt(argv[++i], 10);
            if (!Number.isFinite(parsed) || parsed < 0) {
                throw new Error(`Invalid --max value: ${argv[i]}`);
            }
            options.max = parsed;
        } else if (arg === '--base' && argv[i + 1]) {
            options.baseRef = argv[++i];
        } else if (arg === '--no-base') {
            options.noBase = true;
        } else if (arg === '--require-base') {
            options.requireBase = true;
        }
    }

    return options;
}

function runCli() {
    const options = parseCliArgs(process.argv.slice(2));
    const excludeAbsPath = path.resolve(rootDir, options.file);
    const excludeRelPath = path.relative(rootDir, excludeAbsPath).split(path.sep).join('/');

    if (!fs.existsSync(excludeAbsPath)) {
        console.error(`[ElectronTypecheckRatchet] Exclude list file not found at: ${excludeAbsPath}`);
        process.exit(1);
    }

    const currentExclude = parseExcludeListJson(fs.readFileSync(excludeAbsPath, 'utf8'));
    const allElectronFiles = listElectronCjsFiles(rootDir);
    const excludedSet = new Set(currentExclude);
    const managedFiles = allElectronFiles
        .filter(file => !excludedSet.has(file))
        .map(file => ({ file, content: fs.readFileSync(path.join(rootDir, file), 'utf8') }));

    const configViolations = validateConfigAlignment({
        tsconfigText: fs.readFileSync(path.join(rootDir, DEFAULT_TSCONFIG_PATH), 'utf8'),
        eslintConfigText: fs.readFileSync(path.join(rootDir, DEFAULT_ESLINT_CONFIG_PATH), 'utf8'),
    });
    const tsNocheckHits = findTsNocheckDirectives(managedFiles);
    const suppressionsPath = path.join(rootDir, DEFAULT_SUPPRESSIONS_PATH);
    const currentSuppressions = fs.existsSync(suppressionsPath)
        ? parseElectronNonStyleSuppressions(fs.readFileSync(suppressionsPath, 'utf8'))
        : null;

    let resolvedBaseRef = null;
    let baseExclude = null;
    let baseSuppressions = null;
    let renameMap = new Map();

    if (!options.noBase) {
        const candidateRefs = options.baseRef
            ? [options.baseRef]
            : [
                ...(process.env.GITHUB_BASE_REF ? [`origin/${process.env.GITHUB_BASE_REF}`] : []),
                'origin/main',
            ];

        for (const ref of candidateRefs) {
            const loaded = loadBaseExcludeList(rootDir, ref, excludeRelPath);
            if (loaded !== null) {
                resolvedBaseRef = ref;
                baseExclude = loaded;
                renameMap = readGitRenames(rootDir, ref);
                const baseSuppressionsText = readGitFile(rootDir, ref, DEFAULT_SUPPRESSIONS_PATH);
                if (baseSuppressionsText !== null) {
                    baseSuppressions = parseElectronNonStyleSuppressions(baseSuppressionsText);
                }
                break;
            }
        }

        if (!baseExclude && options.requireBase) {
            console.error(
                `[ElectronTypecheckRatchet] Unable to load Electron typecheck baseline from base ref: ${candidateRefs.join(', ')}`,
            );
            process.exit(1);
        }
    }

    const evaluation = evaluateElectronTypecheckRatchet({
        allElectronFiles,
        currentExclude,
        maxExcluded: options.max,
        baseExclude,
        baseRef: resolvedBaseRef,
        renameMap,
        tsNocheckHits,
        configViolations,
        currentSuppressions,
        baseSuppressions,
    });

    const { total, managed, excluded, coveragePercent } = evaluation.stats;
    const baseSummary = evaluation.baseExcludedCount !== null
        ? ` (base ${resolvedBaseRef}: ${evaluation.baseExcludedCount}, delta: ${excluded - evaluation.baseExcludedCount >= 0 ? '+' : ''}${excluded - evaluation.baseExcludedCount})`
        : ' (base comparison skipped)';
    const suppressionSummary = currentSuppressions
        ? ` | electron/ non-style ESLint suppressions: ${currentSuppressions.total}`
        : '';

    if (!evaluation.ok) {
        console.error(
            `[ElectronTypecheckRatchet] FAILED: managed ${managed}/${total} (${coveragePercent}%), excluded ${excluded}/${options.max}${baseSummary}${suppressionSummary}`,
        );
        for (const violation of evaluation.violations) {
            console.error(`[ElectronTypecheckRatchet]   - ${violation}`);
        }
        console.error(
            '[ElectronTypecheckRatchet] Fix type/lint errors in new or modified electron/**/*.cjs files instead of adding exclusions, wildcards, @ts-nocheck, or non-style suppressions.',
        );
        process.exit(1);
    }

    console.log(
        `[ElectronTypecheckRatchet] OK: managed ${managed}/${total} (${coveragePercent}%), remaining excluded ${excluded}/${options.max}${baseSummary}${suppressionSummary}`,
    );

    if (evaluation.canTightenCeiling) {
        console.log(
            `[ElectronTypecheckRatchet] Ratchet hint: excluded count dropped to ${excluded} (< ${options.max}). `
            + `Lower MAX_ELECTRON_TYPECHECK_EXCLUDED in dev/electron/checkTypecheckRatchet.mjs to ${excluded}.`,
        );
    }
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
    runCli();
}
