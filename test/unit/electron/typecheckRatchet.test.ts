import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    DEFAULT_ESLINT_CONFIG_PATH,
    DEFAULT_EXCLUDE_PATH,
    DEFAULT_SUPPRESSIONS_PATH,
    DEFAULT_TSCONFIG_PATH,
    MAX_ELECTRON_TYPECHECK_EXCLUDED,
    evaluateElectronTypecheckRatchet,
    findTsNocheckDirectives,
    parseElectronNonStyleSuppressions,
    parseExcludeListJson,
    parseGitRenames,
    validateConfigAlignment,
    validateExcludeEntries,
} from '../../../dev/electron/checkTypecheckRatchet.mjs';
// Verifies the Electron main-process typecheck exclusion list, TS/ESLint single-source alignment, and PR ratchet gate.

const repoRoot = path.resolve(import.meta.dirname, '../../..');

function listRealElectronCjsFiles(): string[] {
    const electronDir = path.join(repoRoot, 'electron');
    const results: string[] = [];
    const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.isFile() && entry.name.endsWith('.cjs')) {
                results.push(path.relative(repoRoot, full).split(path.sep).join('/'));
            }
        }
    };
    walk(electronDir);
    return results.sort();
}

describe('checkTypecheckRatchet', () => {
    it('passes against the current repository config and keeps TS/ESLint aligned on Batch 1 modules', () => {
        const allElectronFiles = listRealElectronCjsFiles();
        const currentExclude = parseExcludeListJson(
            fs.readFileSync(path.join(repoRoot, DEFAULT_EXCLUDE_PATH), 'utf8'),
        );
        const configViolations = validateConfigAlignment({
            tsconfigText: fs.readFileSync(path.join(repoRoot, DEFAULT_TSCONFIG_PATH), 'utf8'),
            eslintConfigText: fs.readFileSync(path.join(repoRoot, DEFAULT_ESLINT_CONFIG_PATH), 'utf8'),
        });
        const excludedSet = new Set(currentExclude);
        const managedFiles = allElectronFiles
            .filter(file => !excludedSet.has(file))
            .map(file => ({ file, content: fs.readFileSync(path.join(repoRoot, file), 'utf8') }));
        const tsNocheckHits = findTsNocheckDirectives(managedFiles);
        const currentSuppressions = parseElectronNonStyleSuppressions(
            fs.readFileSync(path.join(repoRoot, DEFAULT_SUPPRESSIONS_PATH), 'utf8'),
        );

        const evaluation = evaluateElectronTypecheckRatchet({
            allElectronFiles,
            currentExclude,
            maxExcluded: MAX_ELECTRON_TYPECHECK_EXCLUDED,
            tsNocheckHits,
            configViolations,
            currentSuppressions,
            baseSuppressions: currentSuppressions,
        });

        expect(evaluation.ok).toBe(true);
        expect(evaluation.violations).toEqual([]);
        expect(evaluation.stats.managed).toBeGreaterThanOrEqual(15);
        expect(evaluation.stats.excluded).toBeLessThanOrEqual(MAX_ELECTRON_TYPECHECK_EXCLUDED);

        for (const batch1File of [
            'electron/externalUrlPolicy.cjs',
            'electron/obsBrowserSourceSecurity.cjs',
            'electron/osEncryption.cjs',
            'electron/preload.cjs',
            'electron/modSystem/guard.cjs',
            'electron/modSystem/modSignature.cjs',
            'electron/modSystem/rawFs.cjs',
            'electron/modSystem/trustedKeys.cjs',
            'electron/modSystem/modDigest.cjs',
        ]) {
            expect(excludedSet.has(batch1File)).toBe(false);
        }
    });

    it('rejects wildcard globs, duplicate entries, unsorted entries, and stale paths', () => {
        const existing = new Set(['electron/a.cjs', 'electron/b.cjs', 'electron/sub/c.cjs']);
        const violations = validateExcludeEntries([
            'electron/sub/*.cjs',
            'electron/b.cjs',
            'electron/a.cjs',
            'electron/a.cjs',
            'electron/missing.cjs',
        ], existing);

        expect(violations.some(v => v.includes('wildcard/glob'))).toBe(true);
        expect(violations.some(v => v.includes('not sorted lexicographically'))).toBe(true);
        expect(violations.some(v => v.includes('Duplicate exclude entry'))).toBe(true);
        expect(violations.some(v => v.includes('Stale exclude entry'))).toBe(true);
    });

    it('detects @ts-nocheck bypass directives in managed files', () => {
        const hits = findTsNocheckDirectives([
            { file: 'electron/clean.cjs', content: "'use strict';\nmodule.exports = {};\n" },
            { file: 'electron/bypassLine.cjs', content: '// @ts-nocheck\nmodule.exports = {};\n' },
            { file: 'electron/bypassBlock.cjs', content: "'use strict';\n/* @ts-nocheck */\nmodule.exports = {};\n" },
        ]);

        expect(hits).toEqual([
            { file: 'electron/bypassLine.cjs', line: 1 },
            { file: 'electron/bypassBlock.cjs', line: 2 },
        ]);
    });

    it('blocks adding new exclusion entries relative to the base branch', () => {
        const allElectronFiles = ['electron/a.cjs', 'electron/b.cjs', 'electron/newModule.cjs'];
        const evaluation = evaluateElectronTypecheckRatchet({
            allElectronFiles,
            currentExclude: ['electron/a.cjs', 'electron/newModule.cjs'],
            maxExcluded: 5,
            baseExclude: ['electron/a.cjs'],
            baseRef: 'origin/main',
        });

        expect(evaluation.ok).toBe(false);
        expect(evaluation.addedEntries).toEqual(['electron/newModule.cjs']);
        expect(evaluation.violations.some(v => v.includes('electron/newModule.cjs'))).toBe(true);
    });

    it('allows migrating an excluded entry when the file is renamed', () => {
        const allElectronFiles = ['electron/renamed.cjs', 'electron/typed.cjs'];
        const renameMap = parseGitRenames('R100\telectron/old.cjs\telectron/renamed.cjs\nM\telectron/typed.cjs\n');
        const evaluation = evaluateElectronTypecheckRatchet({
            allElectronFiles,
            currentExclude: ['electron/renamed.cjs'],
            maxExcluded: 1,
            baseExclude: ['electron/old.cjs'],
            baseRef: 'origin/main',
            renameMap,
        });

        expect(evaluation.ok).toBe(true);
        expect(evaluation.violations).toEqual([]);
        expect(evaluation.stats).toEqual({
            total: 2,
            managed: 1,
            excluded: 1,
            coveragePercent: 50,
        });
    });

    it('blocks new non-style ESLint suppressions under electron/ while ignoring @stylistic/* rules', () => {
        const baseSuppressions = parseElectronNonStyleSuppressions(JSON.stringify({
            'electron/main.cjs': {
                'no-unused-vars': { count: 2 },
                '@stylistic/indent': { count: 10 },
            },
            'src/app.ts': {
                'no-unused-vars': { count: 1 },
            },
        }));
        const currentSuppressions = parseElectronNonStyleSuppressions(JSON.stringify({
            'electron/main.cjs': {
                'no-unused-vars': { count: 3 },
                '@stylistic/indent': { count: 99 },
            },
            'electron/newFile.cjs': {
                '@typescript-eslint/no-floating-promises': { count: 1 },
            },
        }));

        expect(baseSuppressions.total).toBe(2);
        expect(currentSuppressions.total).toBe(4);

        const evaluation = evaluateElectronTypecheckRatchet({
            allElectronFiles: ['electron/main.cjs', 'electron/newFile.cjs'],
            currentExclude: ['electron/main.cjs'],
            maxExcluded: 1,
            baseExclude: ['electron/main.cjs'],
            baseRef: 'origin/main',
            currentSuppressions,
            baseSuppressions,
        });

        expect(evaluation.ok).toBe(false);
        expect(evaluation.increasedSuppressions).toEqual([
            { file: 'electron/main.cjs', ruleId: 'no-unused-vars', previous: 2, current: 3, delta: 1 },
            { file: 'electron/newFile.cjs', ruleId: '@typescript-eslint/no-floating-promises', previous: 0, current: 1, delta: 1 },
        ]);
    });

    it('rejects tsconfig/eslint config drift or reintroducing ELECTRON_TYPED', () => {
        const violations = validateConfigAlignment({
            tsconfigText: JSON.stringify({
                compilerOptions: { allowJs: true, checkJs: true, strict: true, noEmit: true },
                include: ['electron/ipcAccessGuard.cjs'],
                exclude: ['electron/main.cjs'],
            }),
            eslintConfigText: "const ELECTRON_TYPED = ['electron/ipcAccessGuard.cjs'];",
        });

        expect(violations.some(v => v.includes('extends'))).toBe(true);
        expect(violations.some(v => v.includes('must not define its own "exclude"'))).toBe(true);
        expect(violations.some(v => v.includes('ELECTRON_TYPED'))).toBe(true);
    });
});
