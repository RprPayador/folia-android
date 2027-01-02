import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Enforces a one-way ratchet ceiling on android/app/lint-baseline.xml to block silent Lint debt growth.

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const DEFAULT_BASELINE_PATH = 'android/app/lint-baseline.xml';
export const MAX_LINT_BASELINE_ISSUES = 92;

export function parseLintBaselineXml(xmlText) {
    if (typeof xmlText !== 'string' || xmlText.trim().length === 0) {
        throw new Error('Lint baseline XML content is empty.');
    }

    const byId = Object.create(null);
    let total = 0;

    // Match <issue ...> opening tags strictly so the root <issues ...> element is never counted.
    const issueTagPattern = /<issue\b([^>]*)>/g;
    for (const match of xmlText.matchAll(issueTagPattern)) {
        total += 1;
        const attrs = match[1] || '';
        const idMatch = /\bid\s*=\s*["']([^"']+)["']/.exec(attrs);
        const id = idMatch ? idMatch[1] : 'unknown';
        byId[id] = (byId[id] || 0) + 1;
    }

    return { total, byId };
}

export function formatIssueBreakdown(byId, limit = 10) {
    const entries = Object.entries(byId).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (entries.length === 0) return '(none)';
    const shown = entries.slice(0, limit).map(([id, count]) => `${id}=${count}`);
    if (entries.length > limit) {
        shown.push(`+${entries.length - limit} more`);
    }
    return shown.join(', ');
}

/**
 * @param {{
 *   current: { total: number; byId: Record<string, number> };
 *   maxIssues?: number;
 *   base?: { total: number; byId: Record<string, number> } | null;
 *   baseRef?: string | null;
 * }} params
 */
export function evaluateLintBaseline({
    current,
    maxIssues = MAX_LINT_BASELINE_ISSUES,
    base = null,
    baseRef = null,
}) {
    const violations = [];
    const increasedIds = [];

    if (current.total > maxIssues) {
        violations.push(
            `Lint baseline contains ${current.total} <issue> entries, exceeding ceiling ${maxIssues} (+${current.total - maxIssues}).`,
        );
    }

    if (base) {
        if (current.total > base.total) {
            violations.push(
                `Lint baseline grew by +${current.total - base.total} <issue> entries compared to ${baseRef || 'base'} (${base.total} -> ${current.total}).`,
            );
        }
        const allIds = new Set([...Object.keys(current.byId), ...Object.keys(base.byId)]);
        for (const id of [...allIds].sort()) {
            const prevCount = base.byId[id] || 0;
            const nextCount = current.byId[id] || 0;
            if (nextCount > prevCount) {
                const delta = nextCount - prevCount;
                increasedIds.push({ id, previous: prevCount, current: nextCount, delta });
                violations.push(
                    `Lint issue "${id}" grew by +${delta} compared to ${baseRef || 'base'} (${prevCount} -> ${nextCount}).`,
                );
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
        increasedIds,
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
        max: MAX_LINT_BASELINE_ISSUES,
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
        console.error(`[AndroidLintBaseline] Baseline file not found at: ${baselineAbsPath}`);
        process.exit(1);
    }

    const currentXml = fs.readFileSync(baselineAbsPath, 'utf8');
    const current = parseLintBaselineXml(currentXml);

    let resolvedBaseRef = null;
    let base = null;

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
                base = parseLintBaselineXml(baseXml);
                break;
            }
        }

        if (!base && options.requireBase) {
            console.error(
                `[AndroidLintBaseline] Unable to read ${baselineRelPath} from base ref: ${candidateRefs.join(', ')}`,
            );
            process.exit(1);
        }
    }

    const evaluation = evaluateLintBaseline({
        current,
        maxIssues: options.max,
        base,
        baseRef: resolvedBaseRef,
    });

    const baseSummary = base
        ? ` (base ${resolvedBaseRef}: ${base.total}, delta: ${current.total - base.total >= 0 ? '+' : ''}${current.total - base.total})`
        : ' (base comparison skipped: base ref unavailable)';

    if (!evaluation.ok) {
        console.error(`[AndroidLintBaseline] FAILED for ${baselineRelPath}${baseSummary}`);
        for (const violation of evaluation.violations) {
            console.error(`[AndroidLintBaseline]   - ${violation}`);
        }
        if (evaluation.increasedIds.length > 0) {
            const deltaText = evaluation.increasedIds
                .map(item => `${item.id}: ${item.previous} -> ${item.current} (+${item.delta})`)
                .join(', ');
            console.error(`[AndroidLintBaseline] Increased issue IDs: ${deltaText}`);
        }
        console.error(`[AndroidLintBaseline] Current breakdown: ${formatIssueBreakdown(current.byId)}`);
        console.error(
            '[AndroidLintBaseline] Fix the newly introduced Android Lint findings instead of regenerating android/app/lint-baseline.xml.',
        );
        process.exit(1);
    }

    console.log(
        `[AndroidLintBaseline] OK: ${baselineRelPath} has ${current.total}/${options.max} <issue> entries${baseSummary}.`,
    );
    console.log(`[AndroidLintBaseline] Top issue IDs: ${formatIssueBreakdown(current.byId)}`);

    if (evaluation.canTightenCeiling) {
        console.log(
            `[AndroidLintBaseline] Ratchet hint: issue count dropped to ${current.total} (< ${options.max}). `
            + `Consider lowering MAX_LINT_BASELINE_ISSUES in dev/android/checkLintBaseline.mjs to ${current.total}.`,
        );
    }
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
    runCli();
}
