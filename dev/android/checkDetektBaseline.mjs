import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Enforces a one-way ratchet ceiling and high-risk rule zero-growth gate on android/app/detekt-baseline.xml.

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const DEFAULT_BASELINE_PATH = 'android/app/detekt-baseline.xml';
export const MAX_DETEKT_BASELINE_ISSUES = 505;

export const HIGH_RISK_RULES = Object.freeze([
    'SwallowedException',
    'ThrowingExceptionFromFinally',
    'ImplicitDefaultLocale',
    'UnsafeCallOnNullableType',
    'TooGenericExceptionCaught',
    'EmptyFunctionBlock',
    'TooGenericExceptionThrown',
]);

export const HIGH_RISK_RULE_CEILINGS = Object.freeze({
    SwallowedException: 4,
    ThrowingExceptionFromFinally: 1,
    ImplicitDefaultLocale: 1,
    UnsafeCallOnNullableType: 0,
    TooGenericExceptionCaught: 55,
    EmptyFunctionBlock: 15,
    TooGenericExceptionThrown: 14,
});

/**
 * Extracts <ID> entries inside a specific Detekt baseline section (<CurrentIssues> or <ManuallySuppressedIssues>).
 * @param {string} xmlText
 * @param {string} sectionName
 * @returns {string[]}
 */
function extractSectionIds(xmlText, sectionName) {
    const ids = [];
    const sectionPattern = new RegExp(`<${sectionName}\\b[^>]*>([\\s\\S]*?)<\\/${sectionName}>`, 'g');
    const idPattern = /<ID\b[^>]*>([\s\S]*?)<\/ID>/g;

    for (const sectionMatch of xmlText.matchAll(sectionPattern)) {
        const sectionBody = sectionMatch[1] || '';
        for (const idMatch of sectionBody.matchAll(idPattern)) {
            const rawId = (idMatch[1] || '').trim();
            if (rawId.length > 0) {
                ids.push(rawId);
            }
        }
    }

    return ids;
}

/**
 * Extracts the Detekt rule name from a baseline <ID> entry (e.g. "SwallowedException:File.kt$...").
 * @param {string} rawId
 * @returns {string}
 */
function extractRuleName(rawId) {
    const colonIdx = rawId.indexOf(':');
    if (colonIdx > 0) {
        return rawId.slice(0, colonIdx).trim();
    }
    return rawId.trim() || 'unknown';
}

/**
 * Parses android/app/detekt-baseline.xml across both <CurrentIssues> and <ManuallySuppressedIssues>.
 * @param {string} xmlText
 * @returns {{
 *   total: number;
 *   currentIssuesCount: number;
 *   manuallySuppressedCount: number;
 *   byRule: Record<string, number>;
 * }}
 */
export function parseDetektBaselineXml(xmlText) {
    if (typeof xmlText !== 'string' || xmlText.trim().length === 0) {
        throw new Error('Detekt baseline XML content is empty.');
    }

    const withoutComments = xmlText.replace(/<!--[\s\S]*?-->/g, '');
    if (!/<SmellBaseline\b/.test(withoutComments)) {
        throw new Error('Detekt baseline XML is missing root <SmellBaseline> element.');
    }

    const currentIds = extractSectionIds(withoutComments, 'CurrentIssues');
    const manuallySuppressedIds = extractSectionIds(withoutComments, 'ManuallySuppressedIssues');
    const allIds = [...currentIds, ...manuallySuppressedIds];

    /** @type {Record<string, number>} */
    const byRule = Object.create(null);
    for (const rawId of allIds) {
        const rule = extractRuleName(rawId);
        byRule[rule] = (byRule[rule] || 0) + 1;
    }

    return {
        total: allIds.length,
        currentIssuesCount: currentIds.length,
        manuallySuppressedCount: manuallySuppressedIds.length,
        byRule,
    };
}

/**
 * Formats a rule count map in descending frequency order for concise CI diagnostics.
 * @param {Record<string, number>} byRule
 * @param {number} [limit]
 * @returns {string}
 */
export function formatRuleBreakdown(byRule, limit = 10) {
    const entries = Object.entries(byRule).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (entries.length === 0) return '(none)';
    const shown = entries.slice(0, limit).map(([rule, count]) => `${rule}=${count}`);
    if (entries.length > limit) {
        shown.push(`+${entries.length - limit} more`);
    }
    return shown.join(', ');
}

/**
 * @param {{
 *   current: { total: number; currentIssuesCount?: number; manuallySuppressedCount?: number; byRule: Record<string, number> };
 *   maxIssues?: number;
 *   base?: { total: number; currentIssuesCount?: number; manuallySuppressedCount?: number; byRule: Record<string, number> } | null;
 *   baseRef?: string | null;
 *   highRiskRules?: readonly string[];
 *   highRiskCeilings?: Readonly<Record<string, number>> | null;
 *   allowTotalGrowthForBootstrap?: boolean;
 * }} params
 */
export function evaluateDetektBaseline({
    current,
    maxIssues = MAX_DETEKT_BASELINE_ISSUES,
    base = null,
    baseRef = null,
    highRiskRules = HIGH_RISK_RULES,
    highRiskCeilings = HIGH_RISK_RULE_CEILINGS,
    allowTotalGrowthForBootstrap = false,
}) {
    /** @type {string[]} */
    const violations = [];
    /** @type {Array<{ rule: string; previous: number; current: number; delta: number }>} */
    const increasedRules = [];
    /** @type {Array<{ rule: string; previous: number; current: number; delta: number; source: 'base' | 'ceiling' }>} */
    const highRiskViolations = [];

    if (current.total > maxIssues) {
        violations.push(
            `Detekt baseline contains ${current.total} <ID> entries, exceeding ceiling ${maxIssues} (+${current.total - maxIssues}).`,
        );
    }

    if (highRiskCeilings) {
        for (const rule of highRiskRules) {
            if (!Object.prototype.hasOwnProperty.call(highRiskCeilings, rule)) continue;
            const ceiling = highRiskCeilings[rule];
            const nextCount = current.byRule[rule] || 0;
            if (nextCount > ceiling) {
                const delta = nextCount - ceiling;
                violations.push(
                    `High-risk Detekt rule "${rule}" has ${nextCount} <ID> entries, exceeding ceiling ${ceiling} (+${delta}).`,
                );
                highRiskViolations.push({
                    rule,
                    previous: ceiling,
                    current: nextCount,
                    delta,
                    source: 'ceiling',
                });
            }
        }
    }

    if (base) {
        if (!allowTotalGrowthForBootstrap && current.total > base.total) {
            violations.push(
                `Detekt baseline grew by +${current.total - base.total} <ID> entries compared to ${baseRef || 'base'} (${base.total} -> ${current.total}).`,
            );
        }

        const allRules = new Set([...Object.keys(current.byRule), ...Object.keys(base.byRule)]);
        for (const rule of [...allRules].sort()) {
            const prevCount = base.byRule[rule] || 0;
            const nextCount = current.byRule[rule] || 0;
            if (nextCount > prevCount) {
                increasedRules.push({
                    rule,
                    previous: prevCount,
                    current: nextCount,
                    delta: nextCount - prevCount,
                });
            }
        }

        for (const rule of highRiskRules) {
            const prevCount = base.byRule[rule] || 0;
            const nextCount = current.byRule[rule] || 0;
            if (nextCount > prevCount) {
                const delta = nextCount - prevCount;
                violations.push(
                    `High-risk Detekt rule "${rule}" grew by +${delta} compared to ${baseRef || 'base'} (${prevCount} -> ${nextCount}).`,
                );
                highRiskViolations.push({
                    rule,
                    previous: prevCount,
                    current: nextCount,
                    delta,
                    source: 'base',
                });
            }
        }
    }

    return {
        ok: violations.length === 0,
        violations,
        current,
        base,
        baseRef,
        maxIssues,
        canTightenCeiling: current.total < maxIssues,
        increasedRules,
        highRiskViolations,
    };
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

function parseCliArgs(argv) {
    const options = {
        file: DEFAULT_BASELINE_PATH,
        max: MAX_DETEKT_BASELINE_ISSUES,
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
        } else if (!arg.startsWith('-')) {
            options.file = arg;
        }
    }

    return options;
}

function runCli() {
    const options = parseCliArgs(process.argv.slice(2));
    const baselineAbsPath = path.resolve(rootDir, options.file);
    const baselineRelPath = path.relative(rootDir, baselineAbsPath);

    if (!fs.existsSync(baselineAbsPath)) {
        console.error(`[AndroidDetektBaseline] Baseline file not found at: ${baselineAbsPath}`);
        process.exit(1);
    }

    const currentXml = fs.readFileSync(baselineAbsPath, 'utf8');
    const current = parseDetektBaselineXml(currentXml);

    let resolvedBaseRef = null;
    let base = null;
    let baseHasRatchet = true;

    if (!options.noBase) {
        const candidateRefs = options.baseRef
            ? [options.baseRef]
            : [
                ...(process.env.GITHUB_BASE_REF ? [`origin/${process.env.GITHUB_BASE_REF}`] : []),
                'origin/main',
            ];

        for (const ref of candidateRefs) {
            const baseXml = readGitFile(rootDir, ref, baselineRelPath);
            if (baseXml !== null) {
                resolvedBaseRef = ref;
                base = parseDetektBaselineXml(baseXml);
                baseHasRatchet = readGitFile(rootDir, ref, 'dev/android/checkDetektBaseline.mjs') !== null;
                break;
            }
        }

        if (!base && options.requireBase) {
            console.error(
                `[AndroidDetektBaseline] Unable to read ${baselineRelPath} from base ref: ${candidateRefs.join(', ')}`,
            );
            process.exit(1);
        }
    }

    const allowTotalGrowthForBootstrap = Boolean(base && !baseHasRatchet);
    const evaluation = evaluateDetektBaseline({
        current,
        maxIssues: options.max,
        base,
        baseRef: resolvedBaseRef,
        allowTotalGrowthForBootstrap,
    });

    const baseSummary = base
        ? ` (base ${resolvedBaseRef}: ${base.total}, delta: ${current.total - base.total >= 0 ? '+' : ''}${current.total - base.total}${allowTotalGrowthForBootstrap ? ', ratchet bootstrap' : ''})`
        : ' (base comparison skipped: base ref unavailable)';

    const highRiskSummary = HIGH_RISK_RULES
        .map(rule => `${rule}=${current.byRule[rule] || 0}`)
        .join(', ');

    if (!evaluation.ok) {
        console.error(`[AndroidDetektBaseline] FAILED for ${baselineRelPath}${baseSummary}`);
        for (const violation of evaluation.violations) {
            console.error(`[AndroidDetektBaseline]   - ${violation}`);
        }
        if (evaluation.increasedRules.length > 0) {
            const deltaText = evaluation.increasedRules
                .map(item => `${item.rule}: ${item.previous} -> ${item.current} (+${item.delta})`)
                .join(', ');
            console.error(`[AndroidDetektBaseline] Increased rules: ${deltaText}`);
        }
        console.error(`[AndroidDetektBaseline] High-risk rules: ${highRiskSummary}`);
        console.error(`[AndroidDetektBaseline] Current breakdown: ${formatRuleBreakdown(current.byRule)}`);
        console.error(
            '[AndroidDetektBaseline] Fix the newly introduced Detekt findings instead of expanding android/app/detekt-baseline.xml.',
        );
        process.exit(1);
    }

    console.log(
        `[AndroidDetektBaseline] OK: ${baselineRelPath} has ${current.total}/${options.max} <ID> entries`
        + ` (CurrentIssues=${current.currentIssuesCount}, ManuallySuppressedIssues=${current.manuallySuppressedCount})${baseSummary}.`,
    );
    console.log(`[AndroidDetektBaseline] High-risk rules: ${highRiskSummary}`);
    console.log(`[AndroidDetektBaseline] Top rules: ${formatRuleBreakdown(current.byRule)}`);

    if (evaluation.canTightenCeiling) {
        console.log(
            `[AndroidDetektBaseline] Ratchet hint: issue count dropped to ${current.total} (< ${options.max}). `
            + `Consider lowering MAX_DETEKT_BASELINE_ISSUES in dev/android/checkDetektBaseline.mjs to ${current.total}.`,
        );
    }
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
    runCli();
}
