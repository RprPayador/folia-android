import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    HIGH_RISK_RULE_CEILINGS,
    HIGH_RISK_RULES,
    MAX_DETEKT_BASELINE_ISSUES,
    evaluateDetektBaseline,
    parseDetektBaselineXml,
} from '../../../dev/android/checkDetektBaseline.mjs';
import {
    MAX_LINT_BASELINE_ISSUES,
    evaluateLintBaseline,
    parseLintBaselineXml,
} from '../../../dev/android/checkLintBaseline.mjs';
import {
    parseMappingTxt,
    parseSeedsTxt,
    scanAndroidReflectiveSymbols,
    stripSourceComments,
    verifyR8BridgeSymbols,
} from '../../../dev/android/verifyReleaseApk.mjs';

// Verifies the Android Lint baseline ratchet script and R8 reflective bridge symbol verification logic.

const repoRoot = path.resolve(import.meta.dirname, '../../..');

describe('checkLintBaseline', () => {
    it('counts <issue> elements without miscounting the root <issues> tag', () => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<issues format="6" by="lint 8.13.0">
    <issue
        id="UseKtx"
        message="Use the KTX extension">
        <location file="Example.kt" line="10"/>
    </issue>
    <issue id="GradleDependency" message="Newer version available">
        <location file="build.gradle" line="20"/>
    </issue>
    <issue id="UseKtx" message="Another KTX suggestion"/>
</issues>`;

        const parsed = parseLintBaselineXml(xml);
        expect(parsed.total).toBe(3);
        expect(parsed.byId).toEqual({
            UseKtx: 2,
            GradleDependency: 1,
        });
    });

    it('matches the current android/app/lint-baseline.xml at or below the ratchet ceiling', () => {
        const baselinePath = path.join(repoRoot, 'android/app/lint-baseline.xml');
        const parsed = parseLintBaselineXml(fs.readFileSync(baselinePath, 'utf8'));
        expect(parsed.total).toBe(92);
        expect(parsed.total).toBeLessThanOrEqual(MAX_LINT_BASELINE_ISSUES);

        const evaluation = evaluateLintBaseline({
            current: parsed,
            maxIssues: MAX_LINT_BASELINE_ISSUES,
            base: parsed,
            baseRef: 'origin/main',
        });
        expect(evaluation.ok).toBe(true);
        expect(evaluation.violations).toEqual([]);
    });

    it('rejects exceeding the ceiling or growing relative to the base branch', () => {
        const base = { total: 90, byId: { UseKtx: 56, UnusedResources: 7 } };
        const grownWithinCeiling = { total: 91, byId: { UseKtx: 57, UnusedResources: 7 } };
        const overCeiling = { total: 93, byId: { UseKtx: 57, UnusedResources: 7 } };

        const netGrowthEval = evaluateLintBaseline({
            current: grownWithinCeiling,
            maxIssues: 92,
            base,
            baseRef: 'origin/main',
        });
        expect(netGrowthEval.ok).toBe(false);
        expect(netGrowthEval.violations[0]).toContain('grew by +1');
        expect(netGrowthEval.increasedIds).toEqual([{ id: 'UseKtx', previous: 56, current: 57, delta: 1 }]);

        const ceilingEval = evaluateLintBaseline({
            current: overCeiling,
            maxIssues: 92,
            base: null,
            baseRef: null,
        });
        expect(ceilingEval.ok).toBe(false);
        expect(ceilingEval.violations[0]).toContain('exceeding ceiling 92');
    });

    it('blocks per-rule-ID net growth even when total stays flat or decreases', () => {
        const base = { total: 92, byId: { UseKtx: 56, UnusedResources: 7, MissingTranslation: 4 } };
        const flatSwap = {
            total: 92,
            byId: { UseKtx: 55, UnusedResources: 8, MissingTranslation: 4 },
        };

        const flatSwapEval = evaluateLintBaseline({
            current: flatSwap,
            maxIssues: 92,
            base,
            baseRef: 'origin/main',
        });
        expect(flatSwapEval.ok).toBe(false);
        expect(flatSwapEval.increasedIds).toEqual([
            { id: 'UnusedResources', previous: 7, current: 8, delta: 1 },
        ]);
        expect(flatSwapEval.violations).toEqual([
            'Lint issue "UnusedResources" grew by +1 compared to origin/main (7 -> 8).',
        ]);

        const decreasedTotalWithNewRule = {
            total: 90,
            byId: { UseKtx: 53, UnusedResources: 7, MissingTranslation: 4, Recycle: 1 },
        };
        const newRuleEval = evaluateLintBaseline({
            current: decreasedTotalWithNewRule,
            maxIssues: 92,
            base,
            baseRef: 'origin/main',
        });
        expect(newRuleEval.ok).toBe(false);
        expect(newRuleEval.increasedIds).toEqual([
            { id: 'Recycle', previous: 0, current: 1, delta: 1 },
        ]);
        expect(newRuleEval.violations).toEqual([
            'Lint issue "Recycle" grew by +1 compared to origin/main (0 -> 1).',
        ]);
    });

    it('signals ratchet tightening when issue count drops below the ceiling', () => {
        const reduced = { total: 88, byId: { UseKtx: 52 } };
        const evaluation = evaluateLintBaseline({
            current: reduced,
            maxIssues: 92,
            base: { total: 92, byId: { UseKtx: 56 } },
            baseRef: 'origin/main',
        });
        expect(evaluation.ok).toBe(true);
        expect(evaluation.canTightenCeiling).toBe(true);
    });
});

describe('checkDetektBaseline', () => {
    it('counts <ID> entries across both <CurrentIssues> and <ManuallySuppressedIssues> while ignoring XML comments', () => {
        const xml = `<?xml version="1.0" ?>
<SmellBaseline>
  <ManuallySuppressedIssues>
    <ID>SwallowedException:Example.kt$Example$e</ID>
  </ManuallySuppressedIssues>
  <CurrentIssues>
    <!-- <ID>LongMethod:CommentedOut.kt$CommentedOut$fun ignored()</ID> -->
    <ID>LongMethod:Example.kt$Example$fun big()</ID>
    <ID>LongMethod:Example.kt$Example$fun bigger()</ID>
    <ID>ImplicitDefaultLocale:Formatter.kt$Formatter$String.format("%d", 1)</ID>
  </CurrentIssues>
</SmellBaseline>`;

        const parsed = parseDetektBaselineXml(xml);
        expect(parsed.total).toBe(4);
        expect(parsed.currentIssuesCount).toBe(3);
        expect(parsed.manuallySuppressedCount).toBe(1);
        expect(parsed.byRule).toEqual({
            SwallowedException: 1,
            LongMethod: 2,
            ImplicitDefaultLocale: 1,
        });
    });

    it('matches the current android/app/detekt-baseline.xml at or below the ratchet ceiling', () => {
        const baselinePath = path.join(repoRoot, 'android/app/detekt-baseline.xml');
        const parsed = parseDetektBaselineXml(fs.readFileSync(baselinePath, 'utf8'));
        expect(parsed.total).toBe(MAX_DETEKT_BASELINE_ISSUES);
        expect(parsed.total).toBeLessThanOrEqual(MAX_DETEKT_BASELINE_ISSUES);

        expect(HIGH_RISK_RULES).toEqual(
            expect.arrayContaining([
                'TooGenericExceptionCaught',
                'EmptyFunctionBlock',
                'TooGenericExceptionThrown',
            ]),
        );
        expect(HIGH_RISK_RULE_CEILINGS).toMatchObject({
            SwallowedException: 0,
            ThrowingExceptionFromFinally: 0,
            ImplicitDefaultLocale: 0,
            UnsafeCallOnNullableType: 0,
            TooGenericExceptionCaught: 53,
            EmptyFunctionBlock: 7,
            TooGenericExceptionThrown: 14,
        });
        expect(parsed.byRule.SwallowedException || 0).toBe(0);
        expect(parsed.byRule.ThrowingExceptionFromFinally || 0).toBe(0);
        expect(parsed.byRule.ImplicitDefaultLocale || 0).toBe(0);
        expect(parsed.byRule.TooGenericExceptionCaught).toBe(HIGH_RISK_RULE_CEILINGS.TooGenericExceptionCaught);
        expect(parsed.byRule.EmptyFunctionBlock).toBe(HIGH_RISK_RULE_CEILINGS.EmptyFunctionBlock);
        expect(parsed.byRule.TooGenericExceptionThrown).toBe(HIGH_RISK_RULE_CEILINGS.TooGenericExceptionThrown);

        const evaluation = evaluateDetektBaseline({
            current: parsed,
            maxIssues: MAX_DETEKT_BASELINE_ISSUES,
            base: parsed,
            baseRef: 'origin/main',
            highRiskRules: HIGH_RISK_RULES,
            highRiskCeilings: HIGH_RISK_RULE_CEILINGS,
        });
        expect(evaluation.ok).toBe(true);
        expect(evaluation.violations).toEqual([]);
        expect(evaluation.highRiskViolations).toEqual([]);
    });

    it('rejects exceeding the ceiling or growing relative to the base branch', () => {
        const base = { total: 500, byRule: { LongMethod: 107, SwallowedException: 4 } };
        const grownWithinCeiling = { total: 501, byRule: { LongMethod: 108, SwallowedException: 4 } };
        const overCeiling = { total: 511, byRule: { LongMethod: 118, SwallowedException: 4 } };

        const netGrowthEval = evaluateDetektBaseline({
            current: grownWithinCeiling,
            maxIssues: 510,
            base,
            baseRef: 'origin/main',
            highRiskCeilings: null,
        });
        expect(netGrowthEval.ok).toBe(false);
        expect(netGrowthEval.violations[0]).toContain('grew by +1');
        expect(netGrowthEval.increasedRules).toEqual([{ rule: 'LongMethod', previous: 107, current: 108, delta: 1 }]);

        const ceilingEval = evaluateDetektBaseline({
            current: overCeiling,
            maxIssues: 510,
            base: null,
            baseRef: null,
            highRiskCeilings: null,
        });
        expect(ceilingEval.ok).toBe(false);
        expect(ceilingEval.violations[0]).toContain('exceeding ceiling 510');
    });

    it.each([
        ['SwallowedException', 0],
        ['ThrowingExceptionFromFinally', 0],
        ['ImplicitDefaultLocale', 0],
        ['TooGenericExceptionCaught', 53],
        ['EmptyFunctionBlock', 7],
        ['TooGenericExceptionThrown', 14],
    ] as const)(
        'blocks %s growth even when low-risk entries decrease and total stays flat',
        (targetRule, baseCount) => {
            const base = {
                total: MAX_DETEKT_BASELINE_ISSUES,
                byRule: {
                    LongMethod: 101,
                    SwallowedException: 0,
                    ThrowingExceptionFromFinally: 0,
                    ImplicitDefaultLocale: 0,
                    UnsafeCallOnNullableType: 0,
                    TooGenericExceptionCaught: 53,
                    EmptyFunctionBlock: 7,
                    TooGenericExceptionThrown: 14,
                },
            };
            const swappedToHighRisk = {
                total: MAX_DETEKT_BASELINE_ISSUES,
                byRule: {
                    ...base.byRule,
                    LongMethod: 100,
                    [targetRule]: baseCount + 1,
                },
            };

            const evaluation = evaluateDetektBaseline({
                current: swappedToHighRisk,
                maxIssues: MAX_DETEKT_BASELINE_ISSUES,
                base,
                baseRef: 'origin/main',
                highRiskRules: HIGH_RISK_RULES,
                highRiskCeilings: HIGH_RISK_RULE_CEILINGS,
            });
            expect(evaluation.ok).toBe(false);
            expect(evaluation.violations.some(v => v.includes(targetRule))).toBe(true);
            expect(
                evaluation.highRiskViolations.some(
                    v => v.rule === targetRule && v.delta === 1 && v.source === 'base',
                ),
            ).toBe(true);
            expect(
                evaluation.highRiskViolations.some(
                    v => v.rule === targetRule && v.delta === 1 && v.source === 'ceiling',
                ),
            ).toBe(true);

            const noBaseEval = evaluateDetektBaseline({
                current: swappedToHighRisk,
                maxIssues: MAX_DETEKT_BASELINE_ISSUES,
                base: null,
                baseRef: null,
                highRiskRules: HIGH_RISK_RULES,
                highRiskCeilings: HIGH_RISK_RULE_CEILINGS,
            });
            expect(noBaseEval.ok).toBe(false);
            expect(noBaseEval.violations[0]).toContain(targetRule);
            expect(
                noBaseEval.highRiskViolations.some(
                    v => v.rule === targetRule && v.delta === 1 && v.source === 'ceiling',
                ),
            ).toBe(true);
        },
    );

    it('detects additions placed under <ManuallySuppressedIssues>', () => {
        const baseXml = `<?xml version="1.0" ?>
<SmellBaseline>
  <ManuallySuppressedIssues/>
  <CurrentIssues>
    <ID>LongMethod:Example.kt$Example$fun a()</ID>
  </CurrentIssues>
</SmellBaseline>`;
        const grownXml = `<?xml version="1.0" ?>
<SmellBaseline>
  <ManuallySuppressedIssues>
    <ID>UnsafeCallOnNullableType:Example.kt$Example$x!!</ID>
  </ManuallySuppressedIssues>
  <CurrentIssues>
    <ID>LongMethod:Example.kt$Example$fun a()</ID>
  </CurrentIssues>
</SmellBaseline>`;

        const baseParsed = parseDetektBaselineXml(baseXml);
        const grownParsed = parseDetektBaselineXml(grownXml);
        const evaluation = evaluateDetektBaseline({
            current: grownParsed,
            maxIssues: 1,
            base: baseParsed,
            baseRef: 'origin/main',
            highRiskRules: HIGH_RISK_RULES,
            highRiskCeilings: HIGH_RISK_RULE_CEILINGS,
        });
        expect(evaluation.ok).toBe(false);
        expect(evaluation.violations.some(v => v.includes('exceeding ceiling 1'))).toBe(true);
        expect(evaluation.violations.some(v => v.includes('UnsafeCallOnNullableType'))).toBe(true);
    });

    it('signals ratchet tightening when issue count drops below the ceiling', () => {
        const reduced = { total: 450, byRule: { LongMethod: 93, SwallowedException: 0 } };
        const evaluation = evaluateDetektBaseline({
            current: reduced,
            maxIssues: MAX_DETEKT_BASELINE_ISSUES,
            base: { total: MAX_DETEKT_BASELINE_ISSUES, byRule: { LongMethod: 101, SwallowedException: 0 } },
            baseRef: 'origin/main',
            highRiskCeilings: HIGH_RISK_RULE_CEILINGS,
        });
        expect(evaluation.ok).toBe(true);
        expect(evaluation.canTightenCeiling).toBe(true);
    });
});

describe('verifyReleaseApk R8 symbol contract', () => {
    it('strips line and block comments while preserving string literals', () => {
        const src = [
            '// @PluginMethod fun commentedOut()',
            '/* @JavascriptInterface fun blockCommented() */',
            'val url = "https://example.com//not-a-comment"',
            '@PluginMethod',
            'fun realMethod(call: PluginCall) {}',
        ].join('\n');

        const cleaned = stripSourceComments(src);
        expect(cleaned).not.toContain('commentedOut');
        expect(cleaned).not.toContain('blockCommented');
        expect(cleaned).toContain('https://example.com//not-a-comment');
        expect(cleaned).toContain('fun realMethod');
    });

    it('scans FoliaAndroidPlugin reflective entry points from real Android sources', () => {
        const scanned = scanAndroidReflectiveSymbols(path.join(repoRoot, 'android/app/src/main'));
        const folia = scanned.capacitorPlugins.find(
            plugin => plugin.className === 'top.izuna.foliamajor.android.FoliaAndroidPlugin',
        );
        expect(folia).toBeDefined();
        expect(folia?.pluginMethods.length).toBeGreaterThanOrEqual(53);
        expect(folia?.activityCallbacks).toEqual(
            expect.arrayContaining(['handleExportFileResult', 'handlePickLocalDirectoryResult']),
        );
    });

    it('passes when all reflective classes, constructors, and methods are retained without renaming', () => {
        const scannedSymbols = {
            capacitorPlugins: [
                {
                    className: 'top.izuna.foliamajor.android.FoliaAndroidPlugin',
                    simpleName: 'FoliaAndroidPlugin',
                    filePath: 'FoliaAndroidPlugin.kt',
                    pluginMethods: ['updateMediaState', 'scanLocalDirectory'],
                    activityCallbacks: ['handleExportFileResult'],
                    permissionCallbacks: ['handleAudioPermission'],
                },
            ],
            jsInterfaces: [
                {
                    className: 'top.izuna.foliamajor.android.CustomJsBridge',
                    simpleName: 'CustomJsBridge',
                    filePath: 'CustomJsBridge.kt',
                    methods: ['pingNative'],
                },
            ],
        };

        const seedsText = [
            'top.izuna.foliamajor.android.FoliaAndroidPlugin',
            'top.izuna.foliamajor.android.FoliaAndroidPlugin: FoliaAndroidPlugin()',
            'top.izuna.foliamajor.android.FoliaAndroidPlugin: void updateMediaState(com.getcapacitor.PluginCall)',
            'top.izuna.foliamajor.android.FoliaAndroidPlugin: void scanLocalDirectory(com.getcapacitor.PluginCall)',
            'top.izuna.foliamajor.android.FoliaAndroidPlugin: void handleExportFileResult(com.getcapacitor.PluginCall,androidx.activity.result.ActivityResult)',
            'top.izuna.foliamajor.android.FoliaAndroidPlugin: void handleAudioPermission(com.getcapacitor.PluginCall)',
            'com.getcapacitor.MessageHandler: void postMessage(java.lang.String)',
            'top.izuna.foliamajor.android.CustomJsBridge: void pingNative(java.lang.String)',
        ].join('\n');

        const mappingText = [
            'top.izuna.foliamajor.android.FoliaAndroidPlugin -> top.izuna.foliamajor.android.FoliaAndroidPlugin:',
            '    1:2:void updateMediaState(com.getcapacitor.PluginCall):692:692 -> updateMediaState',
            '    1:2:void handleExportFileResult(com.getcapacitor.PluginCall,androidx.activity.result.ActivityResult):786:786 -> handleExportFileResult',
            'com.getcapacitor.MessageHandler -> com.getcapacitor.b0:',
            '    1:8:void postMessage(java.lang.String):54:54 -> postMessage',
            'top.izuna.foliamajor.android.CustomJsBridge -> top.izuna.foliamajor.android.a:',
            '    1:4:void pingNative(java.lang.String):10:10 -> pingNative',
        ].join('\n');

        const result = verifyR8BridgeSymbols({ seedsText, mappingText, scannedSymbols });
        expect(result.ok).toBe(true);
        expect(result.errors).toEqual([]);
        expect(result.summary).toEqual({
            pluginClasses: 1,
            pluginMethods: 2,
            activityCallbacks: 1,
            permissionCallbacks: 1,
            jsInterfaceMethods: 2,
        });
    });

    it('detects missing seeds, missing constructors, and renamed classes or methods', () => {
        const scannedSymbols = {
            capacitorPlugins: [
                {
                    className: 'top.izuna.foliamajor.android.FoliaAndroidPlugin',
                    simpleName: 'FoliaAndroidPlugin',
                    filePath: 'FoliaAndroidPlugin.kt',
                    pluginMethods: ['updateMediaState', 'missingMethod'],
                    activityCallbacks: ['handleExportFileResult'],
                    permissionCallbacks: [],
                },
            ],
            jsInterfaces: [],
        };

        const seedsText = [
            'top.izuna.foliamajor.android.FoliaAndroidPlugin',
            'top.izuna.foliamajor.android.FoliaAndroidPlugin: void updateMediaState(com.getcapacitor.PluginCall)',
            'top.izuna.foliamajor.android.FoliaAndroidPlugin: void handleExportFileResult(com.getcapacitor.PluginCall,androidx.activity.result.ActivityResult)',
            'com.getcapacitor.MessageHandler: void postMessage(java.lang.String)',
        ].join('\n');

        const mappingText = [
            'top.izuna.foliamajor.android.FoliaAndroidPlugin -> top.izuna.foliamajor.android.x:',
            '    1:2:void updateMediaState(com.getcapacitor.PluginCall):692:692 -> a',
            'com.getcapacitor.MessageHandler -> com.getcapacitor.b0:',
            '    1:8:void postMessage(java.lang.String):54:54 -> z',
        ].join('\n');

        const result = verifyR8BridgeSymbols({ seedsText, mappingText, scannedSymbols });
        expect(result.ok).toBe(false);
        expect(result.errors).toEqual(
            expect.arrayContaining([
                expect.stringContaining('@CapacitorPlugin class was renamed in mapping.txt'),
                expect.stringContaining('Missing no-arg constructor in seeds.txt'),
                expect.stringContaining('@PluginMethod method renamed in mapping.txt: top.izuna.foliamajor.android.FoliaAndroidPlugin#updateMediaState -> a'),
                expect.stringContaining('Missing @PluginMethod method in seeds.txt: top.izuna.foliamajor.android.FoliaAndroidPlugin#missingMethod'),
                expect.stringContaining('@JavascriptInterface method renamed in mapping.txt: com.getcapacitor.MessageHandler#postMessage -> z'),
            ]),
        );
    });

    it('parses seeds.txt and mapping.txt cleanly for temporary synthetic @JavascriptInterface Kotlin files', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-r8-scan-'));
        try {
            fs.writeFileSync(
                path.join(tmpDir, 'BridgeSample.kt'),
                `package top.izuna.example\nclass BridgeSample {\n    @JavascriptInterface\n    fun notifyWeb(payload: String) {}\n}\n`,
                'utf8',
            );
            const scanned = scanAndroidReflectiveSymbols(tmpDir);
            expect(scanned.jsInterfaces).toHaveLength(1);
            expect(scanned.jsInterfaces[0].className).toBe('top.izuna.example.BridgeSample');
            expect(scanned.jsInterfaces[0].methods).toEqual(['notifyWeb']);

            const seeds = parseSeedsTxt('top.izuna.example.BridgeSample: void notifyWeb(java.lang.String)\n');
            expect(seeds.methodNamesByClass.get('top.izuna.example.BridgeSample')?.has('notifyWeb')).toBe(true);

            const mapping = parseMappingTxt(
                'top.izuna.example.BridgeSample -> a.b:\n    1:2:void notifyWeb(java.lang.String):4:4 -> notifyWeb\n',
            );
            expect(mapping.methodMappingsByClass.get('top.izuna.example.BridgeSample')?.get('notifyWeb')?.has('notifyWeb')).toBe(true);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
