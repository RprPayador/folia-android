import { describe, expect, it } from 'vitest';
import {
    PROD_ZERO_SUPPRESSION_RULES,
    baselineGrowth,
    compareWithBaseline,
    extractRegisteredCodes,
    forbiddenProductionSuppressions,
    isProductionPath,
    parseBaseline,
    serializeBaseline,
    suppressionGrowth,
    suppressionGrowthWithTransfers,
} from '../../../dev/dedicatus/baseline.mjs';

// test/unit/dedicatus/baseline.test.ts
// Dedicatus 的基线只减不增：新违规（不在基线里）、已修好但还留在基线里（D002）、代码不存在（D003）、
// 比目标分支多出的条目（D001）、ESLint 抑制计数变大（D001）。

const finding = (key: string) => ({ code: key.split(':')[0], file: 'src/a.ts', message: '', key });

describe('dedicatus baseline', () => {
    it('splits findings into fresh and known, and lists stale and unknown entries', () => {
        const result = compareWithBaseline(
            [finding('D101:src/a.ts->src/b.tsx'), finding('D301:src/c.ts')],
            ['D101:src/a.ts->src/b.tsx', 'D102:src/fixed.ts->src/stores/x.tsx', 'D999:src/whatever.ts'],
        );
        expect(result.fresh.map(f => f.key)).toEqual(['D301:src/c.ts']);
        expect(result.known.map(f => f.key)).toEqual(['D101:src/a.ts->src/b.tsx']);
        expect(result.stale).toEqual(['D102:src/fixed.ts->src/stores/x.tsx']);
        expect(result.unknown).toEqual(['D999:src/whatever.ts']);
    });

    it('reports only entries the target branch did not have, and nothing when it has no baseline yet', () => {
        expect(baselineGrowth(['D101:a', 'D301:b'], ['D101:a'])).toEqual(['D301:b']);
        expect(baselineGrowth(['D101:a'], null)).toEqual([]);
    });

    it('serializes sorted, de-duplicated entries that parse back', () => {
        const text = serializeBaseline(['D301:b', 'D101:a', 'D301:b']);
        expect(parseBaseline(text)).toEqual(['D101:a', 'D301:b']);
        expect(() => parseBaseline('{"entries":[1]}')).toThrow();
    });

    it('flags ESLint suppression counts that grew', () => {
        const base = { 'src/a.ts': { 'no-console': { count: 2 } } };
        const current = {
            'src/a.ts': { 'no-console': { count: 3 } },
            'src/b.ts': { '@typescript-eslint/no-explicit-any': { count: 1 } },
            'src/c.ts': {},
        };
        expect(suppressionGrowth(current, base)).toEqual([
            { file: 'src/a.ts', rule: 'no-console', before: 2, after: 3 },
            { file: 'src/b.ts', rule: '@typescript-eslint/no-explicit-any', before: 0, after: 1 },
        ]);
        expect(suppressionGrowth({ 'src/a.ts': { 'no-console': { count: 1 } } }, base)).toEqual([]);
        expect(suppressionGrowth(current, null)).toEqual([]);
    });

    it('extracts registered Dxxx codes from codes.mjs source text', () => {
        const sample = [
            'export const CODES = {',
            "    D135: { name: 'boundary', level: 'error' },",
            "    D612: { name: 'sources', level: 'error' },",
            '};',
        ].join('\n');
        expect([...(extractRegisteredCodes(sample) ?? [])]).toEqual(['D135', 'D612']);
        expect(extractRegisteredCodes(null)).toBeNull();
    });

    it('identifies production paths under src/, shared/, and sources/', () => {
        expect(isProductionPath('src/App.tsx')).toBe(true);
        expect(isProductionPath('shared/protocol.ts')).toBe(true);
        expect(isProductionPath('sources/netease/core/index.ts')).toBe(true);
        expect(isProductionPath('src\\components\\WindowControls.tsx')).toBe(true);
        expect(isProductionPath('test/unit/app.test.ts')).toBe(false);
        expect(isProductionPath('dev/probes/libraryBehavior/useLibraryProbeHarness.ts')).toBe(false);
        expect(isProductionPath('vite.config.ts')).toBe(false);
    });

    it('blocks all 7 high-risk rules in production suppressions (new or manually edited) while allowing non-production paths', () => {
        expect(PROD_ZERO_SUPPRESSION_RULES.size).toBe(7);
        const suppressions = {
            'src/components/Foo.tsx': {
                'react-hooks/rules-of-hooks': { count: 1 },
                '@typescript-eslint/no-misused-promises': { count: 2 },
                '@stylistic/indent': { count: 5 },
            },
            'shared/util.ts': {
                '@typescript-eslint/no-floating-promises': { count: 1 },
                'dedicatus/stale-after-await': { count: 0 },
            },
            'sources/netease/client.ts': {
                'dedicatus/effect-cleanup': { count: 1 },
                'dedicatus/error-text-in-ui': { count: 1 },
                'dedicatus/hot-callback-state': { count: 1 },
            },
            'test/unit/foo.test.ts': {
                '@typescript-eslint/no-misused-promises': { count: 3 },
                '@typescript-eslint/no-floating-promises': { count: 2 },
            },
            'dev/probes/harness.ts': {
                '@typescript-eslint/no-misused-promises': { count: 1 },
            },
            'vite.config.ts': {
                '@typescript-eslint/no-misused-promises': { count: 1 },
            },
        };

        expect(forbiddenProductionSuppressions(suppressions)).toEqual([
            { file: 'shared/util.ts', rule: '@typescript-eslint/no-floating-promises', count: 1 },
            { file: 'sources/netease/client.ts', rule: 'dedicatus/effect-cleanup', count: 1 },
            { file: 'sources/netease/client.ts', rule: 'dedicatus/error-text-in-ui', count: 1 },
            { file: 'sources/netease/client.ts', rule: 'dedicatus/hot-callback-state', count: 1 },
            { file: 'src/components/Foo.tsx', rule: '@typescript-eslint/no-misused-promises', count: 2 },
            { file: 'src/components/Foo.tsx', rule: 'react-hooks/rules-of-hooks', count: 1 },
        ]);
    });

    it('still blocks high-risk production suppressions even when transferred across split files', () => {
        const base = {
            'src/legacy.ts': {
                '@typescript-eslint/no-floating-promises': { count: 1 },
            },
        };
        const current = {
            'src/splitChild.ts': {
                '@typescript-eslint/no-floating-promises': { count: 1 },
            },
        };
        const movedCounts = new Map([['src/splitChild.ts\u0000@typescript-eslint/no-floating-promises', 1]]);
        const { growth, transferred } = suppressionGrowthWithTransfers(
            current,
            base,
            new Map(),
            new Set(['src/splitChild.ts']),
            movedCounts,
        );
        // Transfer accounting alone would exempt moved entries; the zero-suppression gate still catches them.
        expect(growth).toEqual([]);
        expect(transferred).toEqual([
            { file: 'src/splitChild.ts', rule: '@typescript-eslint/no-floating-promises', count: 1 },
        ]);
        expect(forbiddenProductionSuppressions(current)).toEqual([
            { file: 'src/splitChild.ts', rule: '@typescript-eslint/no-floating-promises', count: 1 },
        ]);
    });
});
